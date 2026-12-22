CREATE TABLE "AnnualInvoiceSchedule" (
    "id" TEXT NOT NULL,
    "invoiceId" TEXT NOT NULL,
    "anchorDate" DATE NOT NULL,
    "nextIssueDate" DATE NOT NULL,
    "vatPayerStatus" "VatPayerStatus" NOT NULL,

    CONSTRAINT "AnnualInvoiceSchedule_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "AnnualInvoiceSchedule_invoiceId_key" ON "AnnualInvoiceSchedule"("invoiceId");

CREATE INDEX "AnnualInvoiceSchedule_nextIssueDate_idx" ON "AnnualInvoiceSchedule"("nextIssueDate");

ALTER TABLE "AnnualInvoiceSchedule" ADD CONSTRAINT "AnnualInvoiceSchedule_invoiceId_fkey" FOREIGN KEY ("invoiceId") REFERENCES "Invoice"("id") ON DELETE CASCADE ON UPDATE CASCADE;
