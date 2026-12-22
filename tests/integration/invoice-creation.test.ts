import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  cancelInvoice,
  createInvoice,
  deleteInvoices,
  markInvoicePaid,
  stopAnnualSchedule,
  updateInvoice,
} from "@/app/actions";
import { importInvoices } from "@/app/(app)/import/actions";
import { processAnnualInvoices } from "@/lib/annual-invoices";
import { buildStoredClientSnapshot } from "@/lib/invoice-client";
import { issueInvoice, lockInvoiceProfile } from "@/lib/invoice-issuance";
import { prisma } from "@/lib/prisma";
import { CLIENT_ID, PROFILE_ID, resetDatabase } from "./factory";

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({
  redirect: (url: string) => { throw new Error(url); },
}));

function form(values: Record<string, string> = {}) {
  const data = new FormData();
  for (const [key, value] of Object.entries({
    clientId: CLIENT_ID, issueDate: "2040-02-29", dueDate: "2040-03-14",
    itemName: "Roční hosting", quantity: "1", unitPrice: "999,99", ...values,
  })) data.set(key, value);
  return data;
}

async function createAnnualInvoice() {
  await expect(createInvoice(form({ repeatYearly: "on" }))).rejects.toThrow(/^\/invoices\/(?!new)/);
  return prisma.annualInvoiceSchedule.findFirstOrThrow({ include: { invoice: true } });
}

beforeEach(resetDatabase);

describe("vystavení z adresáře", () => {
  it("použije přesné ID i bez IČO a e-mailu a nepřepíše adresář daty z požadavku", async () => {
    const data = form({ clientName: "Podvržené jméno", clientStreet: "Jiná adresa" });
    const client = await prisma.client.update({
      where: { id: CLIENT_ID },
      data: { companyName: null, fullName: "Jan Novák", street: "Nová 3" },
    });
    await expect(createInvoice(data)).rejects.toThrow(/^\/invoices\/(?!new)/);
    expect(await prisma.client.findMany()).toEqual([client]);
    expect(await prisma.invoice.findFirstOrThrow()).toMatchObject({
      clientId: CLIENT_ID, clientName: "Jan Novák", clientStreet: "Nová 3", number: "204002001",
    });
    expect(await prisma.annualInvoiceSchedule.count()).toBe(0);
  });

  it("nezamění dva klienty se stejným kontaktem", async () => {
    const first = await prisma.client.update({
      where: { id: CLIENT_ID }, data: { email: "info@example.test", ico: "00000019" },
    });
    const second = await prisma.client.create({
      data: { ...first, id: "second-client", companyName: "Druhá firma" },
    });
    await expect(createInvoice(form({ clientId: second.id }))).rejects.toThrow(/^\/invoices\/(?!new)/);
    expect(await prisma.invoice.findFirstOrThrow()).toMatchObject({
      clientId: second.id, clientName: second.companyName, clientEmail: second.email,
    });
    expect(await prisma.client.findUnique({ where: { id: first.id } })).toEqual(first);
  });

  it("odmítne cizí, smazaný i neúplný kontakt bez nového čísla nebo plánu", async () => {
    const profile = await prisma.userProfile.findUniqueOrThrow({ where: { id: PROFILE_ID } });
    await prisma.userProfile.create({
      data: { ...profile, id: "other", createdAt: new Date(profile.createdAt.getTime() + 1000) },
    });
    const client = await prisma.client.update({ where: { id: CLIENT_ID }, data: { postalCode: "" } });
    await prisma.client.create({ data: { ...client, profileId: "other", id: "foreign", postalCode: "11111" } });
    for (const clientId of ["foreign", CLIENT_ID, "", "missing"]) {
      const data = form({ clientId, repeatYearly: "on", clientName: "Nesmí vzniknout",
        clientStreet: "A", clientCity: "Brno", clientPostalCode: "60200" });
      await expect(createInvoice(data)).rejects.toThrow(/^\/invoices\/new\?error=(notfound|required)&clientId=/);
    }
    expect(await prisma.client.count()).toBe(2);
    expect(await prisma.invoice.count()).toBe(0);
    expect(await prisma.invoiceSequence.count()).toBe(0);
    expect(await prisma.annualInvoiceSchedule.count()).toBe(0);
  });

  it("při souběžném prvním vystavení založí jedinou řadu", async () => {
    const manual = () => {
      const data = form({
        clientName: "Nový odběratel", clientStreet: "Ulice 1", clientCity: "Brno",
        clientPostalCode: "60200", clientEmail: "novy@example.test",
      });
      data.delete("clientId");
      return data;
    };
    await Promise.all([manual(), manual()].map((data) =>
      expect(createInvoice(data)).rejects.toThrow(/^\/invoices\/(?!new)/),
    ));
    expect(await prisma.client.count({ where: { email: "novy@example.test" } })).toBe(1);
    expect(await prisma.invoiceSequence.count()).toBe(1);
    expect(await prisma.invoiceSequence.findFirstOrThrow()).toMatchObject({ nextNumber: 3 });
    expect(await prisma.invoice.findMany({ select: { number: true }, orderBy: { number: "asc" } }))
      .toEqual([{ number: "204002001" }, { number: "204002002" }]);
  });

  it("chyba po přidělení čísla vrátí zpět i posun číselné řady", async () => {
    const { invoice } = await createAnnualInvoice();
    const sequence = await prisma.invoiceSequence.findFirstOrThrow();
    await expect(prisma.$transaction(async (tx) => {
      await lockInvoiceProfile(tx);
      const client = await tx.client.findUniqueOrThrow({ where: { id: CLIENT_ID } });
      const next = await issueInvoice(tx, {
        profileId: PROFILE_ID, clientId: client.id, ...buildStoredClientSnapshot(client),
        issueDate: invoice.issueDate, dueDate: invoice.dueDate, taxableSupplyDate: invoice.issueDate,
        notes: null, constantSymbol: null, specificSymbol: null,
        items: [{ name: "Práce", quantity: "1", unit: "ks", unitPriceCents: 500, vatRate: 0 }],
      });
      await tx.annualInvoiceSchedule.update({
        where: { invoiceId: invoice.id }, data: { invoiceId: next.id },
      });
      throw new Error("Přerušení před potvrzením");
    })).rejects.toThrow("Přerušení před potvrzením");
    expect(await prisma.invoice.count()).toBe(1);
    expect(await prisma.invoiceSequence.findFirstOrThrow()).toEqual(sequence);
    expect((await prisma.annualInvoiceSchedule.findFirstOrThrow()).invoiceId).toBe(invoice.id);
  });
});

describe("správa ročního opakování", () => {
  it("změna data přesune výročí a běžné uložení opakování nevypne", async () => {
    const schedule = await createAnnualInvoice();
    expect(schedule.nextIssueDate).toEqual(new Date("2041-02-28"));
    const data = form({
      issueDate: "2040-03-01", clientName: "Jen na dokladu",
      clientStreet: "A", clientCity: "Brno", clientPostalCode: "60200",
    });
    await expect(updateInvoice(schedule.invoiceId, data)).rejects.toThrow("?saved=1");
    expect(await prisma.annualInvoiceSchedule.findFirstOrThrow()).toMatchObject({
      id: schedule.id, anchorDate: new Date("2040-03-01"), nextIssueDate: new Date("2041-03-01"),
    });
    expect((await prisma.invoice.findFirstOrThrow()).number).toBe(schedule.invoice.number);
  });

  it("zastaví opakování i u zaplaceného dokladu bez změny úhrady", async () => {
    const { invoiceId, id } = await createAnnualInvoice();
    await expect(markInvoicePaid(invoiceId)).rejects.toThrow("?paid=1");
    const before = await prisma.invoice.findFirstOrThrow({ include: { payments: true } });
    expect(before.status).toBe("PAID");
    await expect(stopAnnualSchedule(invoiceId, id)).rejects.toThrow("?stopped=1");
    await processAnnualInvoices(new Date("2041-02-28"));
    expect(await prisma.annualInvoiceSchedule.count()).toBe(0);
    expect(await prisma.invoice.findMany({ include: { payments: true } })).toEqual([before]);
  });

  it("při souběhu se zastavením nezůstane aktivní plán na dalším dokladu", async () => {
    const { invoiceId, id } = await createAnnualInvoice();
    await Promise.all([
      processAnnualInvoices(new Date("2041-02-28")),
      expect(stopAnnualSchedule(invoiceId, id)).rejects.toThrow("?stopped=1"),
    ]);
    expect(await prisma.annualInvoiceSchedule.count()).toBe(0);
    const count = await prisma.invoice.count();
    expect([1, 2]).toContain(count);
    await processAnnualInvoices(new Date("2042-02-28"));
    expect(await prisma.invoice.count()).toBe(count);
  });

  it.each(["storno", "smazání"])("%s posledního dokladu ukončí plán", async (action) => {
    const { invoiceId } = await createAnnualInvoice();
    if (action === "storno") {
      await expect(cancelInvoice(invoiceId)).rejects.toThrow("?cancelled=1");
    } else {
      await expect(deleteInvoices(form({ invoiceId }))).rejects.toThrow("?deleted=1");
    }
    expect(await prisma.annualInvoiceSchedule.count()).toBe(0);
  });

  it("odmítne nevyplněný nebo neplatný den a zápornou lhůtu splatnosti", async () => {
    const invalid: Record<string, string>[] = [
      { issueDate: "" }, { dueDate: "" }, { issueDate: "2040-02-30" }, { dueDate: "2040-02-28" },
    ];
    for (const values of invalid) {
      await expect(createInvoice(form({ ...values, repeatYearly: "on" }))).rejects.toThrow("?error=date");
    }
    expect(await prisma.invoice.count()).toBe(0);
    expect(await prisma.annualInvoiceSchedule.count()).toBe(0);
  });

  it("ruční a roční vystavení navážou na importovaná čísla i po změně období", async () => {
    const { invoiceId, id } = await createAnnualInvoice();
    const payload = JSON.stringify([
      { number: "204102017", issueDate: "2041-02-12", items: [{ name: "Práce", quantity: "1", unitPrice: 1 }] },
      { number: "204103001", issueDate: "2041-03-01", items: [{ name: "Práce", quantity: "1", unitPrice: 1 }] },
    ]);
    await expect(importInvoices(form({ payload }))).rejects.toThrow("invoicesCreated=2");
    await Promise.all([
      processAnnualInvoices(new Date("2041-02-28")),
      expect(createInvoice(form({ issueDate: "2041-02-28", dueDate: "2041-03-14" }))).rejects.toThrow(/^\/invoices\/(?!new)/),
    ]);
    const invoices = await prisma.invoice.findMany({
      where: { issueDate: new Date("2041-02-28") }, orderBy: { number: "asc" },
    });
    expect(invoices.map((invoice) => invoice.number)).toEqual(["204102018", "204102019"]);
    // Starý otevřený detail umí zastavit i právě posunutý plán.
    await expect(stopAnnualSchedule(invoiceId, id)).rejects.toThrow("?stopped=1");
    expect(await prisma.annualInvoiceSchedule.count()).toBe(0);
  });
});
