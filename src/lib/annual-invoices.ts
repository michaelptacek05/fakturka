import { PrismaPg } from "@prisma/adapter-pg";

import { PrismaClient } from "@/generated/prisma/client";
import { InvoiceStatus } from "@/generated/prisma/enums";
import { nextAnnualIssueDate, startOfUtcDay } from "@/lib/annual-dates";
import { moneyToCents } from "@/lib/invoice-calculations";
import { buildStoredClientSnapshot } from "@/lib/invoice-client";
import { issueInvoice, lockInvoiceProfile } from "@/lib/invoice-issuance";

// Kontrola běží na pozadí. Podrobnosti výjimek Prisma mohou obsahovat údaje dokladu.
const schedulerDb = new PrismaClient({
  adapter: new PrismaPg({
    allowExitOnIdle: true,
    connectionString: process.env.DATABASE_URL,
  }),
});

export async function processAnnualInvoices(now = new Date()) {
  const issueDate = startOfUtcDay(now);
  const dueSchedules = await schedulerDb.annualInvoiceSchedule.findMany({
    where: { nextIssueDate: { lte: issueDate } },
    select: { id: true },
    orderBy: [{ nextIssueDate: "asc" }, { id: "asc" }],
  });

  for (const { id } of dueSchedules) {
    try {
      await schedulerDb.$transaction(async (tx) => {
        const [locked] = await tx.$queryRaw<{ id: string }[]>`
          SELECT "id" FROM "AnnualInvoiceSchedule"
          WHERE "id" = ${id} AND "nextIssueDate" <= ${issueDate} FOR UPDATE
        `;
        if (!locked) return;

        const profile = await lockInvoiceProfile(tx);
        if (!profile) return;
        const schedule = await tx.annualInvoiceSchedule.findUniqueOrThrow({
          where: { id },
          include: {
            invoice: { include: { client: true, items: { orderBy: { position: "asc" } } } },
          },
        });
        const { invoice } = schedule;
        if (
          invoice.profileId !== profile.id ||
          schedule.vatPayerStatus !== profile.vatPayerStatus ||
          invoice.status === InvoiceStatus.DRAFT ||
          invoice.status === InvoiceStatus.CANCELLED ||
          invoice.currency !== "CZK" ||
          invoice.client.profileId !== invoice.profileId
        ) return;

        const previousIssueDate = startOfUtcDay(invoice.issueDate).getTime();
        const shiftDate = (date: Date) => new Date(
          issueDate.getTime() + (startOfUtcDay(date).getTime() - previousIssueDate),
        );
        const nextInvoice = await issueInvoice(tx, {
          profileId: invoice.profileId,
          clientId: invoice.clientId,
          ...buildStoredClientSnapshot(invoice.client),
          issueDate,
          dueDate: shiftDate(invoice.dueDate),
          taxableSupplyDate: invoice.taxableSupplyDate ? shiftDate(invoice.taxableSupplyDate) : null,
          notes: invoice.notes,
          constantSymbol: invoice.constantSymbol,
          specificSymbol: invoice.specificSymbol,
          items: invoice.items.map((item) => ({
            name: item.name,
            quantity: item.quantity.toFixed(),
            unit: item.unit,
            unitPriceCents: moneyToCents(item.unitPrice.toFixed()),
            vatRate: item.vatRate.toNumber(),
          })),
        });

        await tx.annualInvoiceSchedule.update({
          where: { id },
          data: {
            invoiceId: nextInvoice.id,
            nextIssueDate: nextAnnualIssueDate(schedule.anchorDate, issueDate),
          },
        });
      }, { isolationLevel: "ReadCommitted" });
    } catch {
      console.error("Automatickou roční fakturu se nepodařilo vystavit.");
    }
  }
}
