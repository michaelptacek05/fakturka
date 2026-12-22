"use server";

import { requireSession } from "@/lib/auth-session";

import fs from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import {
  ActivityType,
  InvoiceStatus,
  VatPayerStatus,
} from "@/generated/prisma/enums";
import { nextAnnualIssueDate } from "@/lib/annual-dates";
import { decimalFromCents, toDate } from "@/lib/format";
import { buildClientData, buildStoredClientSnapshot, resolveInvoiceClient } from "@/lib/invoice-client";
import { invoiceAmounts, issueInvoice, lockInvoiceProfile } from "@/lib/invoice-issuance";
import {
  getPaymentSummary,
  resolvePaymentState,
} from "@/lib/invoice-payment";
import {
  DEFAULT_INVOICE_NUMBER_FORMAT,
  normalizeInvoiceNumberFormat,
} from "@/lib/invoice-number";
import {
  getInvoiceAssetExtension,
  getInvoiceAssetStorageRoot,
  INVOICE_ASSET_MIME_TYPES,
  isAllowedInvoiceAssetType,
  MAX_INVOICE_ASSET_SIZE,
  removeStoredInvoiceAsset,
} from "@/lib/invoice-assets";
import { prisma } from "@/lib/prisma";
import { normalizeInvoiceAsset } from "@/lib/invoice-asset-validation";
import {
  getOptionalFormString,
  getRequiredFormString,
  getValidationCode,
  getValidationErrorParam,
  normalizeAccountNumber,
  normalizeBankCode,
  normalizeDic,
  normalizeIban,
  normalizeIco,
  normalizeMoneyToCents,
  normalizeQuantity,
  normalizeVatRate,
  normalizeWholeNumber,
  ValidationError,
} from "@/lib/validation";

/** Data dokladů i výročí reprezentujeme půlnocí UTC. */
function invoiceDate(value: string | null, fallback: Date) {
  const input = value ?? fallback.toISOString().slice(0, 10);
  const date = new Date(`${input}T00:00:00Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input) || !Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== input) {
    throw new ValidationError("date", "Neplatné datum faktury.");
  }
  return date;
}

function parseInvoiceFormData(formData: FormData, isVatPayer: boolean, isRecurring: boolean) {
  const issueInput = getOptionalFormString(formData, "issueDate");
  const dueInput = getOptionalFormString(formData, "dueDate");
  if (isRecurring && (!issueInput || !dueInput)) {
    throw new ValidationError("date", "Vyplňte datum vystavení a splatnosti.");
  }
  const issueDate = invoiceDate(issueInput, new Date());
  const dueDate = invoiceDate(dueInput, new Date(issueDate.getTime() + 14 * 86_400_000));
  if (isRecurring && dueDate < issueDate) {
    throw new ValidationError("date", "Splatnost předchází vystavení.");
  }
  const taxableSupplyDate = isVatPayer
    ? invoiceDate(getOptionalFormString(formData, "taxableSupplyDate"), issueDate)
    : issueDate;

  const itemNames = formData.getAll("itemName");
  const quantities = formData.getAll("quantity");
  const units = formData.getAll("unit");
  const unitPrices = formData.getAll("unitPrice");
  const vatRates = formData.getAll("vatRate");

  const items = itemNames
    .map((value, index) => {
      const name = typeof value === "string" ? value.trim() : "";
      const rawQuantity = quantities[index];
      const rawUnitPrice = unitPrices[index];
      const hasQuantity =
        typeof rawQuantity === "string" && rawQuantity.trim().length > 0;
      const hasUnitPrice =
        typeof rawUnitPrice === "string" && rawUnitPrice.trim().length > 0;

      if (!name && !hasQuantity && !hasUnitPrice) {
        return null;
      }

      if (!name) {
        throw new ValidationError("item", "Položka faktury musí mít název.");
      }

      const quantity = normalizeQuantity(rawQuantity ?? null);
      const unitPriceCents = normalizeMoneyToCents(rawUnitPrice ?? null);
      const vatRate = isVatPayer
        ? normalizeVatRate(vatRates[index] ?? null)
        : 0;
      return {
        name,
        quantity,
        unit:
          typeof units[index] === "string" && units[index].trim()
            ? units[index].trim()
            : "ks",
        unitPriceCents,
        vatRate,
      };
    })
    .filter((item) => item !== null);

  return {
    constantSymbol: getOptionalFormString(formData, "constantSymbol"),
    dueDate,
    issueDate,
    items,
    notes: getOptionalFormString(formData, "notes"),
    specificSymbol: getOptionalFormString(formData, "specificSymbol"),
    taxableSupplyDate,
  };
}

function annualDates(issueDate: Date) {
  return {
    anchorDate: issueDate,
    nextIssueDate: nextAnnualIssueDate(issueDate, new Date()),
  };
}

export async function upsertProfile(formData: FormData) {
  await requireSession();
  let data;
  let invoiceNumberFormat = DEFAULT_INVOICE_NUMBER_FORMAT;

  try {
    invoiceNumberFormat = normalizeInvoiceNumberFormat(
      getOptionalFormString(formData, "invoiceNumberFormat"),
    );
    const displayName = getRequiredFormString(formData, "displayName");
    const street = getRequiredFormString(formData, "street");
    const city = getRequiredFormString(formData, "city");
    const postalCode = getRequiredFormString(formData, "postalCode");
    const ico = normalizeIco(getRequiredFormString(formData, "ico"), true) ?? "";
    const bankCode = normalizeBankCode(
      getRequiredFormString(formData, "bankCode", "bank"),
    );
    const accountNumber = normalizeAccountNumber(
      getRequiredFormString(formData, "accountNumber", "account"),
      bankCode,
    );
    const activityType =
      formData.get("activityType") === ActivityType.SECONDARY
        ? ActivityType.SECONDARY
        : ActivityType.MAIN;
    const applyTaxpayerCredit = formData.get("applyTaxpayerCredit") === "on";
    const flatExpenseRate = normalizeWholeNumber(
      getOptionalFormString(formData, "flatExpenseRate"),
      60,
      { max: 80, min: 0 },
    );
    const taxpayerCredit = normalizeWholeNumber(
      getOptionalFormString(formData, "taxpayerCredit"),
      30_840,
      { max: 1_000_000, min: 0 },
    );
    const socialThreshold = normalizeWholeNumber(
      getOptionalFormString(formData, "socialThreshold"),
      117_521,
      { max: 10_000_000, min: 0 },
    );
    const vatPayerStatus =
      formData.get("vatPayerStatus") === VatPayerStatus.PAYER
        ? VatPayerStatus.PAYER
        : VatPayerStatus.NON_PAYER;

    data = {
      accountNumber,
      bankCode,
      city,
      activityType,
      applyTaxpayerCredit,
      companyName: getOptionalFormString(formData, "companyName"),
      flatExpenseRate,
      socialThreshold,
      taxpayerCredit,
      country: getOptionalFormString(formData, "country") ?? "Česká republika",
      dic: normalizeDic(getOptionalFormString(formData, "dic")),
      displayName,
      iban: normalizeIban(getOptionalFormString(formData, "iban")),
      ico,
      postalCode,
      registryText: getOptionalFormString(formData, "registryText"),
      street,
      swift: getOptionalFormString(formData, "swift"),
      vatPayerStatus,
    };
  } catch (error) {
    redirect(`/settings/profile?error=${getValidationErrorParam(error)}`);
  }

  try {
    const profile = await prisma.userProfile.findFirst({
      orderBy: { createdAt: "asc" },
      select: { id: true },
    });

    const savedProfile = profile
      ? await prisma.userProfile.update({
          data,
          select: { id: true },
          where: { id: profile.id },
        })
      : await prisma.userProfile.create({ data, select: { id: true } });

    // Formát čísla faktury žije na číselné řadě, ne na profilu.
    const sequence = await prisma.invoiceSequence.findFirst({
      orderBy: { createdAt: "asc" },
      select: { format: true, id: true },
      where: { profileId: savedProfile.id },
    });

    if (!sequence) {
      await prisma.invoiceSequence.create({
        data: {
          format: invoiceNumberFormat,
          profileId: savedProfile.id,
        },
      });
    } else if (sequence.format !== invoiceNumberFormat) {
      // periodKey necháváme být — při změně formátu se období neshodne
      // a další faktura správně začne novou řadu od jedničky.
      await prisma.invoiceSequence.update({
        data: { format: invoiceNumberFormat },
        where: { id: sequence.id },
      });
    }
  } catch {
    redirect("/settings/profile?error=db");
  }

  revalidatePath("/");
  revalidatePath("/settings/profile");
  revalidatePath("/invoices/new");
  redirect("/settings/profile?saved=1");
}

export async function createInvoice(formData: FormData) {
  await requireSession();
  const clientId = getOptionalFormString(formData, "clientId");
  if (formData.has("clientId") && (!clientId || formData.getAll("clientId").length !== 1)) {
    redirect("/invoices/new?error=notfound&clientId=");
  }
  const clientParam = clientId ? `&clientId=${encodeURIComponent(clientId)}` : "";
  const repeatYearly = formData.has("repeatYearly");
  if (repeatYearly && (formData.get("repeatYearly") !== "on" || formData.getAll("repeatYearly").length !== 1)) {
    redirect(`/invoices/new?error=validation${clientParam}`);
  }

  let invoiceId;
  try {
    invoiceId = await prisma.$transaction(async (tx) => {
      const profile = await lockInvoiceProfile(tx);
      if (!profile) return null;
      const data = parseInvoiceFormData(
        formData,
        profile.vatPayerStatus === VatPayerStatus.PAYER,
        repeatYearly,
      );
      const client = await resolveInvoiceClient(tx, profile.id, clientId, formData);
      const invoice = await issueInvoice(tx, {
        ...data,
        ...buildStoredClientSnapshot(client),
        clientId: client.id,
        profileId: profile.id,
      });
      if (repeatYearly) {
        await tx.annualInvoiceSchedule.create({
          data: { ...annualDates(data.issueDate), invoiceId: invoice.id, vatPayerStatus: profile.vatPayerStatus },
        });
      }
      return invoice.id;
    });
  } catch (error) {
    const code = error instanceof ValidationError ? getValidationErrorParam(error) : "db";
    redirect(`/invoices/new?error=${code}${clientParam}`);
  }

  if (!invoiceId) redirect("/settings/profile?missingProfile=1");
  revalidatePath("/");
  revalidatePath("/invoices");
  revalidatePath("/clients");
  if (clientId) revalidatePath(`/clients/${clientId}`);
  redirect(`/invoices/${invoiceId}`);
}

export async function stopAnnualSchedule(invoiceId: string, scheduleId: string) {
  await requireSession();
  if (typeof invoiceId !== "string" || !invoiceId || typeof scheduleId !== "string" || !scheduleId) {
    redirect("/invoices?error=notfound");
  }
  try {
    const profile = await prisma.userProfile.findFirst({
      orderBy: { createdAt: "asc" },
      select: { id: true },
    });
    // Stejné ID plánu platí i v případě, že od otevření stránky mezitím
    // proběhlo další vystavení. Žádná vystavená faktura se zde nemění.
    if (profile) {
      await prisma.annualInvoiceSchedule.deleteMany({
        where: { id: scheduleId, invoice: { profileId: profile.id } },
      });
    }
  } catch {
    redirect(`/invoices/${invoiceId}?error=db`);
  }

  revalidatePath("/clients", "layout");
  revalidatePath("/invoices", "layout");
  redirect(`/invoices/${invoiceId}?stopped=1`);
}

export async function updateInvoice(invoiceId: string, formData: FormData) {
  await requireSession();
  let profile;

  try {
    profile = await prisma.userProfile.findFirst({
      orderBy: { createdAt: "asc" },
      select: { id: true, vatPayerStatus: true },
    });
  } catch {
    redirect(`/invoices/${invoiceId}/edit?error=db`);
  }

  if (!profile) {
    redirect("/settings/profile?missingProfile=1");
  }

  try {
    await prisma.$transaction(async (tx) => {
      // Stejné pořadí zámků jako při automatickém vystavení. Souběžná
      // úhrada nesmí projít mezi kontrolou dokladu a zápisem změn.
      await tx.$queryRaw`SELECT id FROM "AnnualInvoiceSchedule" WHERE "invoiceId" = ${invoiceId} FOR UPDATE`;
      await tx.$queryRaw`SELECT id FROM "Invoice" WHERE id = ${invoiceId} FOR UPDATE`;
      const invoice = await tx.invoice.findFirst({
        where: { id: invoiceId, profileId: profile.id },
        select: { issueDate: true, status: true, annualSchedule: true, _count: { select: { payments: true } } },
      });
      if (!invoice) throw new PaymentStateError("notfound");
      if (invoice.status === InvoiceStatus.CANCELLED || invoice.status === InvoiceStatus.PAID) {
        throw new PaymentStateError("readonly");
      }
      if (invoice._count.payments > 0) throw new PaymentStateError("paidlock");

      const { items, ...data } = parseInvoiceFormData(
        formData,
        profile.vatPayerStatus === VatPayerStatus.PAYER,
        Boolean(invoice.annualSchedule),
      );
      // Při běžné editaci zachováme i původní výročí 29. února.
      if (invoice.annualSchedule && invoice.issueDate.getTime() !== data.issueDate.getTime()) {
        await tx.annualInvoiceSchedule.update({ where: { invoiceId }, data: annualDates(data.issueDate) });
      }

      // Úprava odběratele na jednom dokladu nikdy nepřepisuje adresář.
      await tx.invoiceItem.deleteMany({ where: { invoiceId } });
      await tx.invoice.update({
        data: {
          ...data,
          ...buildStoredClientSnapshot(buildClientData(formData)),
          ...invoiceAmounts(items),
        },
        where: { id: invoiceId },
      });
    });
  } catch (error) {
    if (error instanceof PaymentStateError) {
      if (error.code === "notfound") redirect("/invoices?error=notfound");
      redirect(`/invoices/${invoiceId}/edit?error=${error.code}`);
    }
    const code = error instanceof ValidationError ? getValidationErrorParam(error) : "db";
    redirect(`/invoices/${invoiceId}/edit?error=${code}`);
  }

  revalidatePath("/invoices");
  revalidatePath(`/invoices/${invoiceId}`);
  revalidatePath(`/invoices/${invoiceId}/edit`);
  redirect(`/invoices/${invoiceId}?saved=1`);
}

/**
 * Chyba zjištěná až uvnitř transakce. Redirect z callbacku by transakci
 * shodil vlastní výjimkou, proto se kód přenese ven a přesměruje se až tam.
 */
class PaymentStateError extends Error {
  code: string;

  constructor(code: string) {
    super(code);
    this.code = code;
  }
}

/**
 * Přepočte uhrazenou částku a stav dokladu podle evidovaných plateb.
 * Voláme vždy uvnitř transakce, aby se cache `paidAmount` nerozešla s platbami.
 */
async function syncInvoicePaymentState(
  tx: Pick<typeof prisma, "invoice" | "invoicePayment">,
  invoiceId: string,
) {
  const invoice = await tx.invoice.findUnique({
    select: {
      payments: { select: { amount: true, paidOn: true } },
      status: true,
      total: true,
    },
    where: { id: invoiceId },
  });

  if (!invoice) {
    return;
  }

  await tx.invoice.update({
    data: resolvePaymentState({
      currentStatus: invoice.status,
      payments: invoice.payments,
      total: invoice.total,
    }),
    where: { id: invoiceId },
  });
}

export async function addInvoicePayment(invoiceId: string, formData: FormData) {
  await requireSession();
  let amountCents: number;
  let paidOn: Date;
  let note: string | null;

  try {
    amountCents = normalizeMoneyToCents(formData.get("amount"));

    if (amountCents <= 0) {
      throw new ValidationError("payment", "Úhrada musí být kladná částka.");
    }

    paidOn = toDate(getOptionalFormString(formData, "paidOn"), new Date());
    note = getOptionalFormString(formData, "note");
  } catch (error) {
    // Nečitelnou částku hlásíme jako chybu úhrady, ne jako chybu ceníku.
    const code =
      getValidationCode(error) === "amount" ? "payment" : getValidationCode(error);

    redirect(`/invoices/${invoiceId}?error=${encodeURIComponent(code)}`);
  }

  try {
    // Stav se čte až uvnitř transakce: kontrola nad daty načtenými dřív by
    // při dvojím odeslání pustila obě platby a faktura by se přeplatila.
    await prisma.$transaction(
      async (tx) => {
        const invoice = await tx.invoice.findUnique({
          select: { paidAmount: true, status: true, total: true },
          where: { id: invoiceId },
        });

        if (!invoice) {
          throw new PaymentStateError("notfound");
        }

        if (invoice.status === InvoiceStatus.CANCELLED) {
          throw new PaymentStateError("readonly");
        }

        if (amountCents > getPaymentSummary(invoice).remainingCents) {
          throw new PaymentStateError("payment");
        }

        await tx.invoicePayment.create({
          data: {
            amount: decimalFromCents(amountCents),
            invoiceId,
            note,
            paidOn,
          },
        });

        await syncInvoicePaymentState(tx, invoiceId);
      },
      { isolationLevel: "Serializable" },
    );
  } catch (error) {
    if (error instanceof PaymentStateError) {
      if (error.code === "notfound") {
        redirect("/invoices?error=notfound");
      }

      redirect(`/invoices/${invoiceId}?error=${error.code}`);
    }

    redirect(`/invoices/${invoiceId}?error=db`);
  }

  revalidatePath("/");
  revalidatePath("/invoices");
  revalidatePath(`/invoices/${invoiceId}`);
  redirect(`/invoices/${invoiceId}?payment=added`);
}

export async function deleteInvoicePayment(paymentId: string) {
  await requireSession();
  let payment;

  try {
    payment = await prisma.invoicePayment.findUnique({
      select: { invoiceId: true },
      where: { id: paymentId },
    });
  } catch {
    redirect("/invoices?error=db");
  }

  if (!payment) {
    redirect("/invoices?error=notfound");
  }

  const { invoiceId } = payment;

  try {
    await prisma.$transaction(async (tx) => {
      await tx.invoicePayment.delete({ where: { id: paymentId } });
      await syncInvoicePaymentState(tx, invoiceId);
    });
  } catch {
    redirect(`/invoices/${invoiceId}?error=db`);
  }

  revalidatePath("/");
  revalidatePath("/invoices");
  revalidatePath(`/invoices/${invoiceId}`);
  redirect(`/invoices/${invoiceId}?payment=removed`);
}

/**
 * Doplatí zbývající částku jednou platbou. Zkratka pro běžný případ
 * „přišlo to celé“ — historie plateb tím zůstane úplná.
 */
export async function markInvoicePaid(invoiceId: string) {
  await requireSession();
  try {
    await prisma.$transaction(
      async (tx) => {
        const invoice = await tx.invoice.findUnique({
          select: { paidAmount: true, status: true, total: true },
          where: { id: invoiceId },
        });

        if (!invoice) {
          throw new PaymentStateError("notfound");
        }

        if (invoice.status === InvoiceStatus.CANCELLED) {
          throw new PaymentStateError("readonly");
        }

        const { remainingCents } = getPaymentSummary(invoice);

        // Doklad na nulovou částku nemá co doplácet, stav se přesto srovná.
        if (remainingCents > 0) {
          await tx.invoicePayment.create({
            data: {
              amount: decimalFromCents(remainingCents),
              invoiceId,
              paidOn: new Date(),
            },
          });
        }

        await syncInvoicePaymentState(tx, invoiceId);
      },
      { isolationLevel: "Serializable" },
    );
  } catch (error) {
    if (error instanceof PaymentStateError) {
      if (error.code === "notfound") {
        redirect("/invoices?error=notfound");
      }

      redirect(`/invoices/${invoiceId}?error=${error.code}`);
    }

    redirect(`/invoices/${invoiceId}?error=db`);
  }

  revalidatePath("/");
  revalidatePath("/invoices");
  revalidatePath(`/invoices/${invoiceId}`);
  redirect(`/invoices/${invoiceId}?paid=1`);
}

/**
 * Storno ruší doklad, ne pohyb peněz. Když už úhrada přišla, musí volající
 * říct, jestli se odběrateli vrátila — vrácení se zapíše jako záporná platba,
 * takže se v příjmech odečte přesně tam, kde peníze reálně odešly.
 */
export async function cancelInvoice(invoiceId: string, formData?: FormData) {
  await requireSession();
  const shouldRefund = formData?.get("refund") === "1";

  let invoice;

  try {
    invoice = await prisma.invoice.findUnique({
      select: { paidAmount: true, status: true, total: true },
      where: { id: invoiceId },
    });
  } catch {
    redirect(`/invoices/${invoiceId}?error=db`);
  }

  if (!invoice) {
    redirect("/invoices?error=notfound");
  }

  if (invoice.status === InvoiceStatus.CANCELLED) {
    redirect(`/invoices/${invoiceId}?cancelled=1`);
  }

  const { paidCents } = getPaymentSummary(invoice);

  try {
    await prisma.$transaction(
      async (tx) => {
        await tx.annualInvoiceSchedule.deleteMany({ where: { invoiceId } });
        // Stav se přepíná první — `resolvePaymentState` pak stornovaný doklad
        // nepřeklopí zpátky na vystavený, jen dopočítá uhrazenou částku.
        await tx.invoice.update({
          data: { paidAt: null, status: InvoiceStatus.CANCELLED },
          where: { id: invoiceId },
        });

        if (shouldRefund && paidCents > 0) {
          await tx.invoicePayment.create({
            data: {
              amount: decimalFromCents(-paidCents),
              invoiceId,
              note: "Vrácení platby při stornu",
              paidOn: new Date(),
            },
          });
        }

        await syncInvoicePaymentState(tx, invoiceId);
      },
      { isolationLevel: "Serializable" },
    );
  } catch {
    redirect(`/invoices/${invoiceId}?error=db`);
  }

  revalidatePath("/");
  revalidatePath("/invoices");
  revalidatePath(`/invoices/${invoiceId}`);
  redirect(
    `/invoices/${invoiceId}?cancelled=${shouldRefund && paidCents > 0 ? "refunded" : "1"}`,
  );
}

export async function deleteInvoices(formData: FormData) {
  await requireSession();
  const invoiceIds = formData
    .getAll("invoiceId")
    .filter((value): value is string => typeof value === "string" && value.length > 0);

  if (invoiceIds.length === 0) {
    redirect("/invoices?bulkError=empty");
  }

  let deletedCount = 0;
  try {
    const result = await prisma.invoice.deleteMany({
      where: {
        id: { in: invoiceIds },
      },
    });

    deletedCount = result.count;
  } catch {
    redirect("/invoices?bulkError=db");
  }

  revalidatePath("/");
  revalidatePath("/invoices");
  redirect(`/invoices?deleted=${deletedCount}`);
}

export async function createClient(formData: FormData) {
  await requireSession();
  let profile;

  try {
    profile = await prisma.userProfile.findFirst({
      orderBy: { createdAt: "asc" },
      select: { id: true },
    });
  } catch {
    redirect("/clients/new?error=db");
  }

  if (!profile) {
    redirect("/settings/profile?missingProfile=1");
  }

  let data;

  try {
    data = buildClientData(formData);
  } catch (error) {
    redirect(`/clients/new?error=${getValidationErrorParam(error)}`);
  }

  let clientId;

  try {
    const client = await prisma.client.create({
      data: {
        ...data,
        profileId: profile.id,
      },
      select: { id: true },
    });

    clientId = client.id;
  } catch {
    redirect("/clients/new?error=db");
  }

  revalidatePath("/clients");
  redirect(`/clients/${clientId}?saved=1`);
}

export async function updateClient(clientId: string, formData: FormData) {
  await requireSession();
  let profile;

  try {
    profile = await prisma.userProfile.findFirst({
      orderBy: { createdAt: "asc" },
      select: { id: true },
    });
  } catch {
    redirect(`/clients/${clientId}?error=db`);
  }

  if (!profile) {
    redirect("/settings/profile?missingProfile=1");
  }

  let data;

  try {
    data = buildClientData(formData);
  } catch (error) {
    redirect(`/clients/${clientId}?error=${getValidationErrorParam(error)}`);
  }

  try {
    await prisma.client.update({
      data,
      where: { id: clientId },
    });
  } catch {
    redirect(`/clients/${clientId}?error=db`);
  }

  revalidatePath("/clients");
  revalidatePath(`/clients/${clientId}`);
  redirect(`/clients/${clientId}?saved=1`);
}

export async function deleteClient(clientId: string) {
  await requireSession();
  try {
    await prisma.client.delete({
      where: { id: clientId },
    });
  } catch {
    redirect(`/clients/${clientId}?error=delete`);
  }

  revalidatePath("/clients");
  redirect("/clients?deleted=1");
}

export async function uploadInvoiceAsset(formData: FormData) {
  await requireSession();
  const assetType = formData.get("assetType");
  const file = formData.get("assetFile");

  if (!isAllowedInvoiceAssetType(assetType)) {
    redirect("/settings/profile?assetError=validation");
  }

  if (!(file instanceof File) || file.size === 0) {
    redirect("/settings/profile?assetError=missing");
  }

  if (!INVOICE_ASSET_MIME_TYPES.includes(file.type)) {
    redirect("/settings/profile?assetError=type");
  }

  if (file.size > MAX_INVOICE_ASSET_SIZE) {
    redirect("/settings/profile?assetError=size");
  }

  let normalized;
  try {
    normalized = await normalizeInvoiceAsset(Buffer.from(await file.arrayBuffer()), file.type);
  } catch {
    redirect("/settings/profile?assetError=type");
  }

  let profile;

  try {
    profile = await prisma.userProfile.findFirst({
      orderBy: { createdAt: "asc" },
      select: { id: true },
    });
  } catch {
    redirect("/settings/profile?assetError=db");
  }

  if (!profile) {
    redirect("/settings/profile?missingProfile=1");
  }

  const extension = getInvoiceAssetExtension(normalized.mimeType);
  const directory = path.join(getInvoiceAssetStorageRoot(), profile.id);
  const fileName = `${assetType.toLowerCase()}-${randomUUID()}.${extension}`;
  const storagePath = path.join("storage", "invoice-assets", profile.id, fileName);
  const absolutePath = path.join(process.cwd(), storagePath);
  const oldStoragePaths: string[] = [];

  try {
    await fs.mkdir(directory, { recursive: true });
    await fs.writeFile(absolutePath, normalized.data);

    await prisma.$transaction(async (tx) => {
      const oldAssets = await tx.invoiceAsset.findMany({
        select: { storagePath: true },
        where: {
          profileId: profile.id,
          type: assetType,
        },
      });

      oldStoragePaths.push(...oldAssets.map((asset) => asset.storagePath));

      await tx.invoiceAsset.deleteMany({
        where: {
          profileId: profile.id,
          type: assetType,
        },
      });

      await tx.invoiceAsset.create({
        data: {
          fileName: file.name || fileName,
          mimeType: normalized.mimeType,
          profileId: profile.id,
          storagePath,
          type: assetType,
        },
      });
    });
  } catch {
    await removeStoredInvoiceAsset(storagePath);
    redirect("/settings/profile?assetError=db");
  }

  for (const oldStoragePath of oldStoragePaths) {
    try {
      await removeStoredInvoiceAsset(oldStoragePath);
    } catch {
      // The new DB state is already committed; stale files can be cleaned up later.
    }
  }

  revalidatePath("/settings/profile");
  revalidatePath("/invoices");
  redirect("/settings/profile?assetSaved=1");
}

export async function deleteInvoiceAsset(assetId: string) {
  await requireSession();
  let storagePath: string | null = null;

  try {
    const asset = await prisma.invoiceAsset.delete({
      select: { storagePath: true },
      where: { id: assetId },
    });

    storagePath = asset.storagePath;
  } catch {
    redirect("/settings/profile?assetError=delete");
  }

  try {
    await removeStoredInvoiceAsset(storagePath);
  } catch {
    // The asset row is gone; a leftover file must not block the user flow.
  }

  revalidatePath("/settings/profile");
  revalidatePath("/invoices");
  redirect("/settings/profile?assetDeleted=1");
}
