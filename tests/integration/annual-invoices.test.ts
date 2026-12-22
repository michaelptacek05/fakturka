import { beforeEach, describe, expect, it, vi } from "vitest";

import { InvoiceStatus, VatPayerStatus } from "@/generated/prisma/enums";
import { processAnnualInvoices } from "@/lib/annual-invoices";
import { prisma } from "@/lib/prisma";

import { CLIENT_ID, PROFILE_ID, createInvoice, resetDatabase } from "./factory";

function createSchedule({
  invoiceId = "test-invoice",
  anchorDate = new Date("2026-09-01"),
  nextIssueDate = new Date("2027-09-01"),
  vatPayerStatus = VatPayerStatus.NON_PAYER,
}: {
  invoiceId?: string;
  anchorDate?: Date;
  nextIssueDate?: Date;
  vatPayerStatus?: VatPayerStatus;
} = {}) {
  return prisma.annualInvoiceSchedule.create({
    data: { invoiceId, anchorDate, nextIssueDate, vatPayerStatus },
  });
}

beforeEach(resetDatabase);

describe("automatické roční faktury", () => {
  it("počká na den výročí a vystaví právě jednou i při souběhu a opakování", async () => {
    const original = await createInvoice({
      dueDate: new Date("2026-09-18"),
      payments: [{ amount: "0.18", note: "Přijato", paidOn: new Date("2026-09-05") }],
      status: InvoiceStatus.PAID,
      total: "0.18",
    });
    await prisma.userProfile.update({
      where: { id: PROFILE_ID },
      data: { vatPayerStatus: VatPayerStatus.PAYER },
    });
    await prisma.invoice.update({
      where: { id: original.id },
      data: {
        clientName: "Dřívější název",
        clientStreet: "Dřívější ulice 1",
        constantSymbol: "0308",
        specificSymbol: "42",
        notes: "Roční služby",
        taxableSupplyDate: new Date("2026-08-30"),
        subtotal: "0.15",
        vatTotal: "0.03",
      },
    });
    await prisma.invoiceItem.updateMany({
      where: { invoiceId: original.id },
      data: {
        quantity: "0.500000001",
        unitPrice: "0.29",
        vatRate: "21",
        lineSubtotal: "0.15",
        lineVat: "0.03",
      },
    });
    const plan = await createSchedule({ vatPayerStatus: VatPayerStatus.PAYER });
    const source = () => prisma.invoice.findUniqueOrThrow({
      where: { id: original.id },
      include: { items: true, payments: true },
    });
    const before = await source();
    await prisma.client.update({
      where: { id: CLIENT_ID },
      data: { companyName: "Aktuální název", street: "Nová ulice 2" },
    });

    await processAnnualInvoices(new Date("2027-09-01T00:30:00+02:00"));
    expect(await prisma.invoice.count()).toBe(1);

    const now = new Date("2027-09-01T12:00:00Z");
    await Promise.all([processAnnualInvoices(now), processAnnualInvoices(now)]);
    await processAnnualInvoices(now);
    expect(await prisma.invoice.count()).toBe(2);
    expect(await source()).toEqual(before);

    const next = await prisma.invoice.findFirstOrThrow({
      where: { id: { not: original.id } },
      include: { items: true, payments: true, annualSchedule: true },
    });
    expect(next).toMatchObject({
      clientId: CLIENT_ID,
      clientName: "Aktuální název",
      clientStreet: "Nová ulice 2",
      constantSymbol: "0308",
      currency: "CZK",
      dueDate: new Date("2027-09-18"),
      issueDate: new Date("2027-09-01"),
      notes: "Roční služby",
      number: "202709001",
      paidAt: null,
      payments: [],
      specificSymbol: "42",
      status: InvoiceStatus.ISSUED,
      taxableSupplyDate: new Date("2027-08-30"),
      variableSymbol: "202709001",
    });
    expect(next.paidAmount.toString()).toBe("0");
    expect(next.subtotal.toString()).toBe("0.15");
    expect(next.vatTotal.toString()).toBe("0.03");
    expect(next.total.toString()).toBe("0.18");
    expect(next.items).toHaveLength(1);
    expect(next.items[0].quantity.toString()).toBe("0.500000001");
    expect(next.items[0].unitPrice.toString()).toBe("0.29");
    expect(next.items[0].vatRate.toString()).toBe("21");
    expect(next.annualSchedule).toEqual({
      ...plan,
      invoiceId: next.id,
      nextIssueDate: new Date("2028-09-01"),
    });
    expect(await prisma.annualInvoiceSchedule.count()).toBe(1);
  });

  it("po změně plátcovství ponechá plán čekat", async () => {
    await createInvoice();
    const plan = await createSchedule();
    await prisma.userProfile.update({
      where: { id: PROFILE_ID },
      data: { vatPayerStatus: VatPayerStatus.PAYER },
    });
    const now = new Date("2027-09-01");
    await processAnnualInvoices(now);
    expect(await prisma.invoice.count()).toBe(1);
    expect(await prisma.annualInvoiceSchedule.findUnique({ where: { id: plan.id } })).toEqual(plan);
    expect(await prisma.invoiceSequence.count()).toBe(0);

    await prisma.userProfile.update({
      where: { id: PROFILE_ID },
      data: { vatPayerStatus: VatPayerStatus.NON_PAYER },
    });
    await processAnnualInvoices(now);
    expect(await prisma.invoice.count()).toBe(2);
  });

  it("po výpadku vystaví jeden doklad s dnešním datem a vrátí plán k 29. únoru", async () => {
    const original = await createInvoice({ dueDate: new Date("2024-03-15") });
    await prisma.invoice.update({
      where: { id: original.id },
      data: { issueDate: new Date("2024-02-29") },
    });
    const plan = await createSchedule({
      anchorDate: new Date("2024-02-29"),
      nextIssueDate: new Date("2025-02-28"),
    });
    const now = new Date("2028-02-28T13:30:00Z");
    await processAnnualInvoices(now);
    await processAnnualInvoices(now);

    expect(await prisma.invoice.count()).toBe(2);
    const current = await prisma.annualInvoiceSchedule.findUniqueOrThrow({
      where: { id: plan.id },
      include: { invoice: true },
    });
    expect(current).toMatchObject({
      anchorDate: new Date("2024-02-29"),
      nextIssueDate: new Date("2028-02-29"),
      invoice: {
        issueDate: new Date("2028-02-28"),
        dueDate: new Date("2028-03-14"),
        taxableSupplyDate: null,
      },
    });
  });

  it("po chybě neúplné předlohy zpracuje další splatný plán", async () => {
    const invalid = await createInvoice({ id: "incomplete-invoice" });
    const incompleteClient = await prisma.client.create({
      data: { profileId: PROFILE_ID, city: "", street: "", postalCode: "" },
    });
    await prisma.invoice.update({
      where: { id: invalid.id },
      data: { clientId: incompleteClient.id, issueDate: new Date("2026-08-31") },
    });
    const invalidPlan = await createSchedule({
      invoiceId: invalid.id,
      anchorDate: new Date("2026-08-31"),
      nextIssueDate: new Date("2027-08-31"),
    });
    await createInvoice();
    const validPlan = await createSchedule();

    const errorLog = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await processAnnualInvoices(new Date("2027-09-01"));
      expect(errorLog.mock.calls).toEqual([["Automatickou roční fakturu se nepodařilo vystavit."]]);
    } finally {
      errorLog.mockRestore();
    }

    expect(await prisma.invoice.count()).toBe(3);
    expect(await prisma.annualInvoiceSchedule.findUnique({ where: { id: invalidPlan.id } })).toEqual(invalidPlan);
    const updated = await prisma.annualInvoiceSchedule.findUniqueOrThrow({
      where: { id: validPlan.id },
      include: { invoice: true },
    });
    expect(updated.invoice).toMatchObject({
      number: "202709001",
      clientId: CLIENT_ID,
      issueDate: new Date("2027-09-01"),
    });
    expect(updated.nextIssueDate).toEqual(new Date("2028-09-01"));
  });
});
