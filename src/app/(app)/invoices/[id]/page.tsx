import { requireSession } from "@/lib/auth-session";
import Link from "next/link";
import Image from "next/image";
import { notFound } from "next/navigation";
import { ArrowLeft, Download, Pencil } from "lucide-react";

import { stopAnnualSchedule } from "@/app/actions";
import { InvoicePaymentsCard } from "@/components/invoices/invoice-payments-card";
import { InvoiceStatusActions } from "@/components/invoices/invoice-status-actions";
import { PaymentQr } from "@/components/invoices/payment-qr";
import { PrintButton } from "@/components/invoices/print-button";
import { Alert } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardTitle } from "@/components/ui/card";
import { ConfirmForm } from "@/components/ui/confirm-form";
import { SubmitButton } from "@/components/ui/submit-button";
import { InvoiceAssetType, VatPayerStatus } from "@/generated/prisma/enums";
import { formatAnnualDate, startOfUtcDay } from "@/lib/annual-dates";
import { formatCurrency, formatDate, numberFormatter } from "@/lib/format";
import { formatQuantity } from "@/lib/invoice-calculations";
import {
  fromCents,
  getInvoiceVisualState,
  getPaymentSummary,
  type InvoiceVisualState,
  type PayableInvoice,
} from "@/lib/invoice-payment";
import { prisma } from "@/lib/prisma";
import { getValidationMessage } from "@/lib/validation";

export const dynamic = "force-dynamic";

type InvoiceDetailPageProps = {
  params: Promise<{
    id: string;
  }>;
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
};

async function getInvoice(id: string) {
  try {
    return await prisma.invoice.findUnique({
      include: {
        annualSchedule: true,
        items: {
          orderBy: { position: "asc" },
        },
        payments: {
          orderBy: { paidOn: "desc" },
        },
        profile: {
          include: {
            assets: {
              orderBy: { createdAt: "desc" },
            },
          },
        },
      },
      where: { id },
    });
  } catch {
    return null;
  }
}

/** Text i barva štítku se řídí vizuálním stavem, ať detail říká totéž co seznam. */
const visualStateBadges: Record<
  InvoiceVisualState,
  {
    label: string;
    variant: "default" | "destructive" | "outline" | "success" | "warning";
  }
> = {
  cancelled: { label: "Stornováno", variant: "outline" },
  default: { label: "Koncept", variant: "default" },
  overdue: { label: "Po splatnosti", variant: "destructive" },
  paid: { label: "Zaplaceno", variant: "success" },
  partial: { label: "Částečně uhrazeno", variant: "warning" },
  unpaid: { label: "Vystaveno", variant: "warning" },
};

function getStatusBadge(invoice: PayableInvoice) {
  return visualStateBadges[getInvoiceVisualState(invoice)];
}

function getErrorMessage(error?: string | string[]) {
  if (error === "db") {
    return "Akci se nepodařilo dokončit, protože databáze není dostupná.";
  }

  if (error === "readonly") {
    return "Tuto akci nelze provést, protože je faktura stornovaná.";
  }

  return getValidationMessage(error);
}

export default async function InvoiceDetailPage({
  params,
  searchParams,
}: InvoiceDetailPageProps) {
  await requireSession();
  const { id } = await params;
  const invoice = await getInvoice(id);
  const query = await searchParams;

  if (!invoice) {
    notFound();
  }

  const { annualSchedule } = invoice;
  const flashMessage =
    query?.saved === "1"
      ? "Změny faktury byly uloženy."
      : query?.paid === "1"
        ? "Faktura byla označena jako zaplacená."
        : query?.cancelled === "refunded"
          ? "Faktura byla stornována a vrácení úhrady zaevidováno."
          : query?.cancelled === "1"
            ? "Faktura byla stornována."
            : query?.payment === "added"
              ? "Úhrada byla zaevidována."
              : query?.payment === "removed"
                ? "Úhrada byla smazána."
                : query?.stopped === "1" && !annualSchedule
                  ? "Roční opakování bylo zastaveno."
                  : null;
  const errorMessage = getErrorMessage(query?.error);

  const today = startOfUtcDay(new Date());
  const supplierName = invoice.profile.companyName || invoice.profile.displayName;
  const clientName = invoice.clientName;
  const isVatPayer = invoice.profile.vatPayerStatus === VatPayerStatus.PAYER;
  const status = getStatusBadge(invoice);
  const summary = getPaymentSummary(invoice);
  const remaining = fromCents(summary.remainingCents);
  const logo = invoice.profile.assets.find(
    (asset) => asset.type === InvoiceAssetType.LOGO,
  );
  const signature = invoice.profile.assets.find(
    (asset) => asset.type === InvoiceAssetType.SIGNATURE,
  );
  const stamp = invoice.profile.assets.find(
    (asset) => asset.type === InvoiceAssetType.STAMP,
  );

  return (
    <div className="mx-auto w-full max-w-6xl space-y-6 px-4 py-8 sm:px-6 lg:px-8 print:block print:max-w-none print:p-0">
      <div className="print-hidden flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
        <div className="space-y-2">
          <Button
            asChild
            variant="link"
            className="text-sm text-muted-foreground hover:text-foreground"
          >
            <Link href="/invoices">
              <ArrowLeft className="size-4" aria-hidden="true" />
              Zpět na faktury
            </Link>
          </Button>
          <div className="flex flex-wrap items-center gap-3">
            <h1 className="text-2xl font-semibold tracking-tight">
              {invoice.number}
            </h1>
            <Badge variant={status.variant}>{status.label}</Badge>
          </div>
          <p className="text-sm text-muted-foreground">
            {clientName} · splatnost {formatDate(invoice.dueDate)}
            {summary.isPartiallyPaid
              ? ` · zbývá ${formatCurrency(remaining, invoice.currency)}`
              : ""}
            {invoice.paidAt ? ` · uhrazeno ${formatDate(invoice.paidAt)}` : ""}
          </p>
        </div>

        <div className="flex flex-wrap gap-2 sm:justify-end">
          <Button asChild variant="outline" size="sm">
            <Link href={`/invoices/${invoice.id}/edit`}>
              <Pencil className="size-4" aria-hidden="true" />
              Upravit
            </Link>
          </Button>
          <InvoiceStatusActions
            invoiceId={invoice.id}
            paidCents={summary.paidCents}
            status={invoice.status}
          />
          <Button asChild variant="outline" size="sm">
            <Link href={`/invoices/${invoice.id}/pdf`}>
              <Download className="size-4" aria-hidden="true" />
              PDF
            </Link>
          </Button>
          <PrintButton />
        </div>
      </div>

      {flashMessage ? (
        <div className="print-hidden">
          <Alert variant="success" title={flashMessage} />
        </div>
      ) : null}

      {errorMessage ? (
        <div className="print-hidden">
          <Alert variant="destructive" title={errorMessage} />
        </div>
      ) : null}

      {annualSchedule ? (
        <Card className="print-hidden">
          <CardContent className="space-y-3 px-4 py-3">
            <div className="flex flex-col items-start gap-3 sm:flex-row sm:justify-between">
              <div className="space-y-1 text-sm">
                <CardTitle className="text-sm">Roční opakování</CardTitle>
                <p>
                  Další vystavení{" "}
                  <strong className="whitespace-nowrap font-medium">
                    {formatAnnualDate(annualSchedule.nextIssueDate)}
                  </strong>
                </p>
                <p className="text-muted-foreground">
                  Příští faktura převezme položky z tohoto dokladu a údaje
                  odběratele z adresáře. Stornováním nebo smazáním tohoto
                  dokladu opakování ukončíte.
                </p>
              </div>
              <ConfirmForm
                action={stopAnnualSchedule.bind(null, invoice.id, annualSchedule.id)}
                message="Opravdu chcete zastavit roční opakování této faktury?"
              >
                <SubmitButton
                  variant="outline"
                  size="sm"
                  pendingLabel="Zastavuji…"
                >
                  Zastavit opakování
                </SubmitButton>
              </ConfirmForm>
            </div>
            {annualSchedule.vatPayerStatus !== invoice.profile.vatPayerStatus ? (
              <Alert
                variant="warning"
                title="Automatické vystavování čeká kvůli změně plátcovství DPH."
              >
                Zastavte opakování a založte novou sérii s odpovídajícími sazbami
                DPH.
              </Alert>
            ) : null}
            {annualSchedule.nextIssueDate < today ? (
              <Alert variant="warning" title="Termín vystavení uplynul.">
                Zkontrolujte údaje odběratele v adresáři. Pokud jsou splněné
                podmínky série, aplikace se může o vystavení pokusit znovu.
              </Alert>
            ) : null}
          </CardContent>
        </Card>
      ) : null}

      <InvoicePaymentsCard
        currency={invoice.currency}
        invoiceId={invoice.id}
        paidAmount={invoice.paidAmount}
        payments={invoice.payments}
        status={invoice.status}
        total={invoice.total}
      />

      {/*
        List faktury zůstává vždy světlý — je to náhled tiskového dokumentu,
        takže se záměrně neřídí tmavým motivem aplikace.
      */}
      <article className="print-sheet mx-auto min-h-[297mm] w-full max-w-[210mm] rounded-lg bg-white p-8 text-zinc-950 shadow-sm ring-1 ring-zinc-200 print:min-h-0 print:w-auto print:max-w-none print:rounded-none print:p-0 print:shadow-none print:ring-0">
        <header className="flex flex-col gap-8 border-b-2 border-zinc-950 pb-8 sm:flex-row sm:items-start sm:justify-between print:flex-row">
          <div className="flex items-start gap-4">
            {logo ? (
              <Image
                src={`/invoice-assets/${logo.id}`}
                alt="Logo"
                width={96}
                height={64}
                className="max-h-16 w-auto object-contain"
                unoptimized
              />
            ) : null}
            <div>
              <p className="text-sm font-medium uppercase tracking-wide text-zinc-500">
                {isVatPayer ? "Faktura — daňový doklad" : "Faktura"}
              </p>
              <h2 className="mt-2 text-3xl font-semibold tracking-tight">
                {invoice.number}
              </h2>
            </div>
          </div>
          <div className="text-left text-sm sm:text-right print:text-right">
            <p className="font-semibold">{supplierName}</p>
            <p>{invoice.profile.street}</p>
            <p>
              {invoice.profile.postalCode} {invoice.profile.city}
            </p>
            <p>{invoice.profile.country}</p>
          </div>
        </header>

        <section className="grid gap-8 border-b border-zinc-300 py-8 sm:grid-cols-2 print:grid-cols-2">
          <div>
            <h3 className="text-xs font-semibold uppercase tracking-wide text-zinc-500">
              Dodavatel
            </h3>
            <div className="mt-3 text-sm leading-6">
              <p className="font-semibold">{supplierName}</p>
              <p>{invoice.profile.street}</p>
              <p>
                {invoice.profile.postalCode} {invoice.profile.city}
              </p>
              <p>{invoice.profile.country}</p>
              <p>IČO: {invoice.profile.ico}</p>
              {invoice.profile.dic ? <p>DIČ: {invoice.profile.dic}</p> : null}
              {isVatPayer ? null : <p>Nejsem plátce DPH.</p>}
              {invoice.profile.registryText ? (
                <p className="mt-2 text-zinc-600">
                  {invoice.profile.registryText}
                </p>
              ) : null}
            </div>
          </div>

          <div>
            <h3 className="text-xs font-semibold uppercase tracking-wide text-zinc-500">
              Odběratel
            </h3>
            <div className="mt-3 text-sm leading-6">
              <p className="font-semibold">{clientName}</p>
              <p>{invoice.clientStreet}</p>
              <p>
                {invoice.clientPostalCode} {invoice.clientCity}
              </p>
              <p>{invoice.clientCountry}</p>
              {invoice.clientIco ? <p>IČO: {invoice.clientIco}</p> : null}
              {invoice.clientDic ? <p>DIČ: {invoice.clientDic}</p> : null}
            </div>
          </div>
        </section>

        <section className="grid gap-4 border-b border-zinc-300 py-6 text-sm sm:grid-cols-3 print:grid-cols-3">
          {[
            {
              label: "Datum vystavení",
              value: formatDate(invoice.issueDate),
            },
            // DUZP patří jen na daňový doklad, neplátce ho neuvádí.
            ...(isVatPayer
              ? [
                  {
                    label: "DUZP",
                    value: formatDate(
                      invoice.taxableSupplyDate ?? invoice.issueDate,
                    ),
                  },
                ]
              : []),
            {
              label: "Datum splatnosti",
              value: formatDate(invoice.dueDate),
            },
            {
              // Symboly drží vlastní řádek, i když bez DUZP zbyde místo vedle dat.
              className: "sm:col-start-1 print:col-start-1",
              label: "Variabilní symbol",
              value: invoice.variableSymbol,
            },
            {
              label: "Konstantní symbol",
              value: invoice.constantSymbol || "—",
            },
            {
              label: "Specifický symbol",
              value: invoice.specificSymbol || "—",
            },
          ].map((entry) => (
            <div className={entry.className} key={entry.label}>
              <p className="text-xs uppercase tracking-wide text-zinc-500">
                {entry.label}
              </p>
              <p className="mt-1 font-medium">{entry.value}</p>
            </div>
          ))}
        </section>

        <section className="py-8">
          <div
            className="overflow-x-auto print:overflow-visible"
            role="region"
            aria-label="Položky faktury"
            tabIndex={0}
          >
            <table className="w-full border-collapse text-sm">
              <thead>
                <tr className="border-b border-zinc-950 text-left">
                  <th className="py-3 pr-3 font-semibold">Položka</th>
                  <th className="px-3 py-3 text-right font-semibold">Množství</th>
                  <th className="px-3 py-3 text-right font-semibold">Cena / j.</th>
                  {isVatPayer ? (
                    <th className="px-3 py-3 text-right font-semibold">DPH</th>
                  ) : null}
                  <th className="py-3 pl-3 text-right font-semibold">Celkem</th>
                </tr>
              </thead>
              <tbody>
                {invoice.items.map((item) => (
                  <tr
                    className="border-b border-zinc-200 print-break-inside-avoid"
                    key={item.id}
                  >
                    <td className="py-3 pr-3">{item.name}</td>
                    <td className="px-3 py-3 text-right">
                      {formatQuantity(item.quantity)} {item.unit}
                    </td>
                    <td className="px-3 py-3 text-right">
                      {formatCurrency(item.unitPrice, invoice.currency)}
                    </td>
                    {isVatPayer ? (
                      <td className="px-3 py-3 text-right">
                        {numberFormatter.format(Number(item.vatRate))} %
                      </td>
                    ) : null}
                    <td className="py-3 pl-3 text-right font-medium">
                      {formatCurrency(item.lineTotal, invoice.currency)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        <section className="grid gap-6 border-t border-zinc-300 pt-6 sm:grid-cols-[minmax(0,1fr)_270px] print:grid-cols-[minmax(0,1fr)_270px]">
          <div className="min-w-0 text-sm leading-6">
            <h3 className="text-xs font-semibold uppercase tracking-wide text-zinc-500">
              Platební údaje
            </h3>
            <p className="mt-3">
              Číslo účtu:{" "}
              <strong>
                {invoice.profile.accountNumber}/{invoice.profile.bankCode}
              </strong>
            </p>
            {invoice.profile.iban ? <p>IBAN: {invoice.profile.iban}</p> : null}
            {invoice.profile.swift ? (
              <p>SWIFT: {invoice.profile.swift}</p>
            ) : null}
            <p>Variabilní symbol: {invoice.variableSymbol}</p>
            {/* QR platí vždy na doplatek — u uhrazené faktury nemá co načítat. */}
            {invoice.currency === "CZK" && summary.remainingCents > 0 ? (
              <PaymentQr
                accountNumber={invoice.profile.accountNumber}
                amount={remaining}
                bankCode={invoice.profile.bankCode}
                currency={invoice.currency}
                dueDate={invoice.dueDate}
                iban={invoice.profile.iban}
                invoiceNumber={invoice.number}
                swift={invoice.profile.swift}
                variableSymbol={invoice.variableSymbol}
              />
            ) : null}
            {signature || stamp ? (
              <div className="mt-5 flex flex-wrap items-end gap-4">
                {signature ? (
                  <div>
                    <p className="text-xs font-semibold uppercase tracking-wide text-zinc-500">
                      Podpis
                    </p>
                    <Image
                      src={`/invoice-assets/${signature.id}`}
                      alt="Podpis"
                      width={160}
                      height={80}
                      className="mt-2 max-h-20 w-auto object-contain"
                      unoptimized
                    />
                  </div>
                ) : null}
                {stamp ? (
                  <div>
                    <p className="text-xs font-semibold uppercase tracking-wide text-zinc-500">
                      Razítko
                    </p>
                    <Image
                      src={`/invoice-assets/${stamp.id}`}
                      alt="Razítko"
                      width={120}
                      height={90}
                      className="mt-2 max-h-24 w-auto object-contain"
                      unoptimized
                    />
                  </div>
                ) : null}
              </div>
            ) : null}
            {invoice.notes ? (
              <p className="mt-5 text-zinc-700">{invoice.notes}</p>
            ) : null}
          </div>

          <div className="grid min-w-0 content-start gap-2 text-sm">
            {/* Bez DPH je mezisoučet totéž co celková částka, řádky by jen opakovaly. */}
            {isVatPayer ? (
              <>
                <div className="flex justify-between">
                  <span>Mezisoučet</span>
                  <strong>{formatCurrency(invoice.subtotal, invoice.currency)}</strong>
                </div>
                <div className="flex justify-between">
                  <span>DPH</span>
                  <strong>{formatCurrency(invoice.vatTotal, invoice.currency)}</strong>
                </div>
              </>
            ) : null}
            <div className="mt-2 flex justify-between border-t-2 border-zinc-950 pt-3 text-lg">
              <span>Celkem k úhradě</span>
              <strong>{formatCurrency(invoice.total, invoice.currency)}</strong>
            </div>
            {summary.isPartiallyPaid ? (
              <>
                <div className="flex justify-between text-zinc-600">
                  <span>Uhrazeno</span>
                  <strong className="font-medium">
                    {formatCurrency(fromCents(summary.paidCents), invoice.currency)}
                  </strong>
                </div>
                <div className="flex justify-between border-t border-zinc-300 pt-2 font-semibold">
                  <span>Zbývá k úhradě</span>
                  <strong>{formatCurrency(remaining, invoice.currency)}</strong>
                </div>
              </>
            ) : null}
          </div>
        </section>
      </article>
    </div>
  );
}
