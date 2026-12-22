import type { Invoice, InvoiceSequence, Prisma, UserProfile } from "@/generated/prisma/client";
import { InvoiceStatus } from "@/generated/prisma/enums";
import { decimalFromCents } from "@/lib/format";
import { calculateInvoiceLine, sumInvoiceLines } from "@/lib/invoice-calculations";
import type { buildStoredClientSnapshot } from "@/lib/invoice-client";
import {
  applyInvoiceNumberTokens,
  buildInvoiceNumber,
  buildVariableSymbol,
  DEFAULT_INVOICE_NUMBER_FORMAT,
  extractInvoiceSerial,
  getInvoicePeriodKey,
} from "@/lib/invoice-number";
import { ValidationError } from "@/lib/validation";

type InvoiceLine = {
  name: string;
  quantity: string;
  unit: string;
  unitPriceCents: number;
  vatRate: number;
};

type InvoiceInput = Pick<Invoice,
  "profileId" | "clientId" | "issueDate" | "taxableSupplyDate" | "dueDate" |
  "constantSymbol" | "specificSymbol" | "notes"
> & ReturnType<typeof buildStoredClientSnapshot> & { items: InvoiceLine[] };

/** Zámek před načtením odběratele serializuje i úplně první vystavení,
 * kdy ještě není co zamknout v číselné řadě. Současně podrží režim DPH. */
export async function lockInvoiceProfile(tx: Prisma.TransactionClient) {
  const [profile] = await tx.$queryRaw<Pick<UserProfile, "id" | "vatPayerStatus">[]>`
    SELECT id, "vatPayerStatus"::text FROM "UserProfile"
    ORDER BY "createdAt" LIMIT 1 FOR NO KEY UPDATE
  `;
  return profile;
}

/** Jeden výpočet a formát uložení pro ruční vystavení, opakování i editaci. */
export function invoiceAmounts(items: InvoiceLine[]) {
  if (!items.length) throw new ValidationError("item", "Faktura musí mít alespoň jednu položku.");
  const amounts = items.map(calculateInvoiceLine);
  const { subtotalCents, totalCents, vatTotalCents } = sumInvoiceLines(amounts);
  if (!Number.isSafeInteger(totalCents) || totalCents < 0 || totalCents > 999_999_999_999) {
    throw new ValidationError("amount", "Částka je mimo rozsah databáze.");
  }
  return {
    items: {
      create: items.map((item, index) => ({
        lineSubtotal: decimalFromCents(amounts[index].lineSubtotalCents),
        lineTotal: decimalFromCents(amounts[index].lineTotalCents),
        lineVat: decimalFromCents(amounts[index].lineVatCents),
        name: item.name,
        position: index + 1,
        quantity: item.quantity,
        unit: item.unit,
        unitPrice: decimalFromCents(item.unitPriceCents),
        vatRate: item.vatRate.toFixed(2),
      })),
    },
    subtotal: decimalFromCents(subtotalCents),
    total: decimalFromCents(totalCents),
    vatTotal: decimalFromCents(vatTotalCents),
  };
}

async function allocateNumber(tx: Prisma.TransactionClient, profileId: string, issueDate: Date) {
  const [sequence] = await tx.$queryRaw<InvoiceSequence[]>`
    SELECT * FROM "InvoiceSequence" WHERE "profileId" = ${profileId}
    ORDER BY "createdAt" LIMIT 1 FOR UPDATE
  `;
  const format = sequence?.format ?? DEFAULT_INVOICE_NUMBER_FORMAT;
  const periodKey = getInvoicePeriodKey(format, issueDate);
  let serial = sequence?.periodKey === periodKey ? sequence.nextNumber : 1;
  let number = buildInvoiceNumber(format, issueDate, serial);

  // Po importu či návratu do dřívějšího období už zde mohou být doklady.
  // Porovnáváme čísla, protože datum na importovaném dokladu se může lišit.
  if (sequence?.periodKey !== periodKey || await tx.invoice.findUnique({
    select: { id: true },
    where: { profileId_number: { profileId, number } },
  })) {
    const prefix = applyInvoiceNumberTokens(format.split("#")[0], issueDate);
    const existing = await tx.invoice.findMany({
      select: { number: true },
      where: { profileId, number: { startsWith: prefix } },
    });
    for (const candidate of existing) {
      const used = extractInvoiceSerial(format, issueDate, candidate.number);
      // Do sloupce Int se musí vejít i čítač za nově vydaným číslem.
      if (used !== null && used >= serial && used + 2 <= 2_147_483_647) serial = used + 1;
    }
    number = buildInvoiceNumber(format, issueDate, serial);
  }

  const data = { nextNumber: serial + 1, periodKey };
  const saved = sequence
    ? await tx.invoiceSequence.update({ data, where: { id: sequence.id } })
    : await tx.invoiceSequence.create({ data: { ...data, format, profileId } });
  return { number, sequenceId: saved.id, variableSymbol: buildVariableSymbol(number) };
}

export async function issueInvoice(tx: Prisma.TransactionClient, { items, ...data }: InvoiceInput) {
  const amounts = invoiceAmounts(items);
  const numbering = await allocateNumber(tx, data.profileId, data.issueDate);
  return tx.invoice.create({
    data: {
      ...data,
      ...amounts,
      ...numbering,
      currency: "CZK",
      status: InvoiceStatus.ISSUED,
    },
    select: { id: true },
  });
}
