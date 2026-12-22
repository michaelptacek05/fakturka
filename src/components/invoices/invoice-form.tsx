"use client";

import { calculateInvoiceLine, moneyToCents, sumInvoiceLines } from "@/lib/invoice-calculations";

import Link from "next/link";
import { useId, useMemo, useState } from "react";
import { Plus, Trash2 } from "lucide-react";

import { CompanyLookup } from "@/components/ares/company-lookup";
import { Button } from "@/components/ui/button";
import { SubmitButton } from "@/components/ui/submit-button";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Field, InputField, TextareaField } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { formatAnnualDate, nextAnnualIssueDate } from "@/lib/annual-dates";
import type { buildStoredClientSnapshot } from "@/lib/invoice-client";
import { cn } from "@/lib/utils";

type InvoiceRow = {
  id: string;
  name: string;
  quantity: string;
  unit: string;
  unitPrice: string;
  vatRate: string;
};

type InvoiceItemInput = Omit<InvoiceRow, "id">;

type InvoiceFormValues = {
  clientCity: string;
  clientCountry: string;
  clientDic: string;
  clientEmail: string;
  clientIco: string;
  clientName: string;
  clientPhone: string;
  clientPostalCode: string;
  clientStreet: string;
  constantSymbol: string;
  notes: string;
  specificSymbol: string;
};

export type StoredClient = ReturnType<typeof buildStoredClientSnapshot> & {
  id: string;
  clientPhone: string | null;
};

type InvoiceFormProps = {
  action: (formData: FormData) => void;
  defaultDueDate: string;
  defaultIssueDate: string;
  defaultTaxableSupplyDate?: string;
  defaultValues?: Partial<InvoiceFormValues>;
  hasAnnualSchedule?: boolean;
  initialItems?: InvoiceItemInput[];
  isVatPayer: boolean;
  readOnly?: boolean;
  storedClient?: StoredClient;
  submitLabel?: string;
  todayUtc?: string;
};

const dueDatePresets = [
  { label: "Ihned", value: "0" },
  { label: "7 dní", value: "7" },
  { label: "10 dní", value: "10" },
  { label: "14 dní", value: "14" },
  { label: "30 dní", value: "30" },
  { label: "Vlastní…", value: "custom" },
] as const;

type DueDatePreset = (typeof dueDatePresets)[number]["value"];

/** Běžné české sazby DPH pro rychlé nastavení položky. */
const vatRatePresets = ["0", "12", "21"];

function parseNumber(value: string) {
  const parsed = Number.parseFloat(value.replace(/\s/g, "").replace(",", "."));

  return Number.isFinite(parsed) ? parsed : 0;
}

const currencyFormatter = new Intl.NumberFormat("cs-CZ", {
  currency: "CZK",
  maximumFractionDigits: 2,
  minimumFractionDigits: 2,
  style: "currency",
});

function formatCurrency(value: number) {
  return currencyFormatter.format(value);
}

function parseDateInput(value: string) {
  if (!value) {
    return null;
  }

  const [year, month, day] = value.split("-").map(Number);

  if (!year || !month || !day) {
    return null;
  }

  return new Date(year, month - 1, day);
}

function formatDateInput(date: Date) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");

  return `${year}-${month}-${day}`;
}

function addDaysToInputDate(value: string, days: number) {
  const date = parseDateInput(value);

  if (!date) {
    return value;
  }

  date.setDate(date.getDate() + days);

  return formatDateInput(date);
}

function getDayDiff(startValue: string, endValue: string) {
  const start = parseDateInput(startValue);
  const end = parseDateInput(endValue);

  if (!start || !end) {
    return null;
  }

  return Math.round((end.getTime() - start.getTime()) / 86_400_000);
}

function getInitialDueDatePreset(
  issueDate: string,
  dueDate: string,
): DueDatePreset {
  const diff = getDayDiff(issueDate, dueDate);
  const preset = dueDatePresets.find((item) => item.value === String(diff));

  return preset?.value ?? "custom";
}

function createEmptyRow(): InvoiceRow {
  return {
    id: crypto.randomUUID(),
    name: "",
    quantity: "1",
    unit: "ks",
    unitPrice: "",
    vatRate: "21",
  };
}

function getRowAmounts(row: InvoiceRow, isVatPayer: boolean) {
  try {
    return calculateInvoiceLine({
      quantity: row.quantity.replace(/\s/g, "").replace(",", ".") || "0",
      unitPriceCents: moneyToCents(parseNumber(row.unitPrice)),
      vatRate: isVatPayer ? parseNumber(row.vatRate) : 0,
    });
  } catch {
    // Rozepsané číslo není chyba formuláře; definitivně jej ověří server.
    return { lineSubtotalCents: 0, lineVatCents: 0, lineTotalCents: 0 };
  }
}

function getRowTotal(row: InvoiceRow, isVatPayer: boolean) {
  return getRowAmounts(row, isVatPayer).lineTotalCents / 100;
}

function StoredClientSummary({ client }: { client: StoredClient }) {
  return (
    <CardContent className="flex flex-col items-start justify-between gap-4 sm:flex-row">
      <input type="hidden" name="clientId" value={client.id} />
      <div className="min-w-0 space-y-2 wrap-anywhere text-sm">
        <div>
          <p className="font-medium">{client.clientName}</p>
          <p>{client.clientStreet}</p>
          <p>{client.clientPostalCode} {client.clientCity}</p>
          <p>{client.clientCountry}</p>
        </div>
        {client.clientIco ? <p>IČO {client.clientIco}</p> : null}
        {client.clientDic ? <p>DIČ {client.clientDic}</p> : null}
        {client.clientEmail ? <p>E-mail {client.clientEmail}</p> : null}
        {client.clientPhone ? <p>Telefon {client.clientPhone}</p> : null}
      </div>
      <Button asChild size="sm" variant="outline">
        <Link href={`/clients/${encodeURIComponent(client.id)}`}>Upravit odběratele</Link>
      </Button>
    </CardContent>
  );
}

export function InvoiceForm({
  action,
  defaultDueDate,
  defaultIssueDate,
  defaultTaxableSupplyDate,
  defaultValues,
  hasAnnualSchedule = false,
  initialItems,
  isVatPayer,
  readOnly = false,
  storedClient,
  submitLabel = "Vystavit fakturu",
  todayUtc,
}: InvoiceFormProps) {
  // ID prvků musí být stejné na serveru i v prohlížeči, jinak React
  // nahlásí neshodu při hydrataci. Náhodné row.id slouží jen jako React key.
  const fieldPrefix = useId();
  const [rows, setRows] = useState<InvoiceRow[]>(() => {
    if (initialItems && initialItems.length > 0) {
      return initialItems.map((item) => ({
        id: crypto.randomUUID(),
        ...item,
      }));
    }

    return [createEmptyRow()];
  });
  const [issueDate, setIssueDate] = useState(defaultIssueDate);
  const [repeatYearly, setRepeatYearly] = useState(false);
  const isRecurring = hasAnnualSchedule || repeatYearly;
  const [taxableSupplyDate, setTaxableSupplyDate] = useState(
    defaultTaxableSupplyDate ?? defaultIssueDate,
  );
  const [dueDate, setDueDate] = useState(defaultDueDate);
  const [dueDatePreset, setDueDatePreset] = useState<DueDatePreset>(() =>
    getInitialDueDatePreset(defaultIssueDate, defaultDueDate),
  );

  const values: InvoiceFormValues = {
    clientCity: defaultValues?.clientCity ?? "",
    clientCountry: defaultValues?.clientCountry ?? "Česká republika",
    clientDic: defaultValues?.clientDic ?? "",
    clientEmail: defaultValues?.clientEmail ?? "",
    clientIco: defaultValues?.clientIco ?? "",
    clientName: defaultValues?.clientName ?? "",
    clientPhone: defaultValues?.clientPhone ?? "",
    clientPostalCode: defaultValues?.clientPostalCode ?? "",
    clientStreet: defaultValues?.clientStreet ?? "",
    constantSymbol: defaultValues?.constantSymbol ?? "",
    notes: defaultValues?.notes ?? "",
    specificSymbol: defaultValues?.specificSymbol ?? "",
  };
  const isEditable = !readOnly;
  const annualAnchor = repeatYearly && /^\d{4}-\d{2}-\d{2}$/.test(issueDate)
    ? new Date(`${issueDate}T00:00:00Z`)
    : null;
  const nextIssueDate = todayUtc && annualAnchor && Number.isFinite(annualAnchor.getTime())
    ? nextAnnualIssueDate(annualAnchor, new Date(`${todayUtc}T00:00:00Z`))
    : null;

  const totals = useMemo(
    () => {
      const sum = sumInvoiceLines(rows.map((row) => getRowAmounts(row, isVatPayer)));
      return { subtotal: sum.subtotalCents / 100, total: sum.totalCents / 100, vat: sum.vatTotalCents / 100 };
    },
    [isVatPayer, rows],
  );

  function updateRow(id: string, patch: Partial<InvoiceRow>) {
    setRows((currentRows) =>
      currentRows.map((row) => (row.id === id ? { ...row, ...patch } : row)),
    );
  }

  function removeRow(id: string) {
    setRows((currentRows) =>
      currentRows.length === 1
        ? currentRows
        : currentRows.filter((row) => row.id !== id),
    );
  }

  function updateDueDateFromInput(nextDueDate: string) {
    const diff = getDayDiff(issueDate, nextDueDate);
    const preset = dueDatePresets.find((item) => item.value === String(diff));

    setDueDate(nextDueDate);
    setDueDatePreset(preset?.value ?? "custom");
  }

  return (
    <form action={action} className="space-y-6">
      <Card>
        <CardHeader>
          <CardTitle>Termíny</CardTitle>
        </CardHeader>
        <CardContent>
          <div
            className={cn(
              "grid gap-4",
              isVatPayer ? "md:grid-cols-4" : "md:grid-cols-3",
            )}
          >
            <Field label="Datum vystavení" htmlFor="issueDate">
              <Input
                id="issueDate"
                type="date"
                name="issueDate"
                required={isRecurring}
                value={issueDate}
                onChange={(event) => {
                  const nextIssueDate = event.target.value;

                  if (todayUtc && taxableSupplyDate === issueDate) {
                    setTaxableSupplyDate(nextIssueDate);
                  }
                  setIssueDate(nextIssueDate);

                  if (dueDatePreset !== "custom") {
                    setDueDate(
                      addDaysToInputDate(nextIssueDate, Number(dueDatePreset)),
                    );
                  }
                }}
                disabled={!isEditable}
              />
            </Field>

            {/* Neplátce DUZP neuvádí; server za něj dosadí datum vystavení. */}
            {isVatPayer ? (
              <Field
                label="DUZP"
                htmlFor="taxableSupplyDate"
                hint="Datum zdanitelného plnění"
              >
                <Input
                  id="taxableSupplyDate"
                  type="date"
                  name="taxableSupplyDate"
                  value={taxableSupplyDate}
                  onChange={(event) => setTaxableSupplyDate(event.target.value)}
                  disabled={!isEditable}
                />
              </Field>
            ) : null}

            <Field label="Splatnost za" htmlFor="dueDatePreset">
              <Select
                id="dueDatePreset"
                value={dueDatePreset}
                onChange={(event) => {
                  const nextPreset = event.target.value as DueDatePreset;

                  setDueDatePreset(nextPreset);

                  if (nextPreset !== "custom") {
                    setDueDate(addDaysToInputDate(issueDate, Number(nextPreset)));
                  }
                }}
                disabled={!isEditable}
              >
                {dueDatePresets.map((preset) => (
                  <option key={preset.value} value={preset.value}>
                    {preset.label}
                  </option>
                ))}
              </Select>
            </Field>

            <Field label="Datum splatnosti" htmlFor="dueDate">
              <Input
                id="dueDate"
                type="date"
                name="dueDate"
                required={isRecurring}
                min={isRecurring ? issueDate : undefined}
                value={dueDate}
                onChange={(event) => updateDueDateFromInput(event.target.value)}
                disabled={!isEditable}
              />
            </Field>
          </div>
          {isEditable && todayUtc ? (
            <div className="mt-4 border-t border-border pt-2">
              <label className="inline-flex min-h-11 items-center gap-2.5 text-sm font-medium">
                <input
                  type="checkbox"
                  name="repeatYearly"
                  value="on"
                  checked={repeatYearly}
                  onChange={(event) => setRepeatYearly(event.target.checked)}
                  aria-describedby={`${fieldPrefix}-annual-preview`}
                  className="size-4 accent-primary focus-visible:ring-[3px] focus-visible:ring-ring/35"
                />
                Opakovat každý rok
              </label>
              <div id={`${fieldPrefix}-annual-preview`} role="status" className="text-sm text-muted-foreground">
                {repeatYearly ? (
                  nextIssueDate ? (
                    <p>
                      Další fakturu automaticky vystavíme{" "}
                      <time className="whitespace-nowrap" dateTime={nextIssueDate.toISOString().slice(0, 10)}>
                        {formatAnnualDate(nextIssueDate)}
                      </time>
                      . Odeslání odběrateli je na vás.
                    </p>
                  ) : (
                    <p>Pro výpočet dalšího termínu zadejte datum vystavení.</p>
                  )
                ) : null}
              </div>
            </div>
          ) : null}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Odběratel</CardTitle>
          {!storedClient && todayUtc ? (
            <CardDescription>
              Údaje se uloží na fakturu i do adresáře odběratelů.
            </CardDescription>
          ) : null}
        </CardHeader>
        {storedClient ? <StoredClientSummary client={storedClient} /> : (
          <CardContent className="space-y-6">
            {isEditable ? (
              <CompanyLookup
                label="Vyhledat odběratele v ARES podle názvu firmy"
                fieldNames={{
                  city: "clientCity",
                  country: "clientCountry",
                  dic: "clientDic",
                  ico: "clientIco",
                  name: "clientName",
                  postalCode: "clientPostalCode",
                  street: "clientStreet",
                }}
              />
            ) : null}

            <div className="grid grid-cols-2 gap-4">
              <InputField
                className="col-span-2"
                label="Firma nebo jméno"
                name="clientName"
                required
                placeholder="Název firmy nebo jméno odběratele"
                defaultValue={values.clientName}
                disabled={!isEditable}
              />
              <InputField
                className="col-span-2 sm:col-span-1"
                label="Ulice a číslo"
                name="clientStreet"
                required
                defaultValue={values.clientStreet}
                disabled={!isEditable}
              />
              <InputField
                label="Město"
                name="clientCity"
                required
                defaultValue={values.clientCity}
                disabled={!isEditable}
              />
              <InputField
                label="PSČ"
                name="clientPostalCode"
                required
                defaultValue={values.clientPostalCode}
                disabled={!isEditable}
              />
              <InputField
                label="Země"
                name="clientCountry"
                defaultValue={values.clientCountry}
                disabled={!isEditable}
              />
              <InputField
                label="IČO"
                name="clientIco"
                inputMode="numeric"
                defaultValue={values.clientIco}
                disabled={!isEditable}
              />
              <InputField
                label="DIČ"
                name="clientDic"
                defaultValue={values.clientDic}
                disabled={!isEditable}
              />
              <InputField
                label="E-mail"
                name="clientEmail"
                type="email"
                defaultValue={values.clientEmail}
                disabled={!isEditable}
              />
              <InputField
                label="Telefon"
                name="clientPhone"
                defaultValue={values.clientPhone}
                disabled={!isEditable}
              />
            </div>
          </CardContent>
        )}
      </Card>

      <Card>
        <CardHeader className="flex-col items-start justify-between gap-4 sm:flex-row">
          <div className="space-y-1">
            <CardTitle>Položky faktury</CardTitle>
            <CardDescription>
              Služby nebo produkty účtované odběrateli.
            </CardDescription>
          </div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() =>
              setRows((currentRows) => [...currentRows, createEmptyRow()])
            }
            disabled={!isEditable}
          >
            <Plus className="size-4" aria-hidden="true" />
            Přidat položku
          </Button>
        </CardHeader>

        <CardContent className="space-y-4">
          <div className="divide-y divide-border">
            {rows.map((row, index) => (
              <div
                className="py-4 first:pt-0 last:pb-0"
                key={row.id}
              >
                <div
                  className={cn(
                    "grid grid-cols-2 gap-3",
                    isVatPayer
                      ? "lg:grid-cols-[minmax(0,1.6fr)_100px_90px_140px_110px_auto]"
                      : "lg:grid-cols-[minmax(0,1.6fr)_100px_90px_140px_auto]",
                  )}
                >
                  <Field className="col-span-2 lg:col-span-1" label="Název" htmlFor={`${fieldPrefix}-name-${index}`} required>
                    <Input
                      id={`${fieldPrefix}-name-${index}`}
                      name="itemName"
                      required
                      placeholder="Např. Konzultace, vývoj, hosting"
                      value={row.name}
                      onChange={(event) =>
                        updateRow(row.id, { name: event.target.value })
                      }
                      disabled={!isEditable}
                    />
                  </Field>

                  <Field
                    label="Množství"
                    htmlFor={`${fieldPrefix}-quantity-${index}`}
                    hint="Až 9 desetinných míst."
                    required
                  >
                    <Input
                      id={`${fieldPrefix}-quantity-${index}`}
                      name="quantity"
                      required
                      inputMode="decimal"
                      value={row.quantity}
                      onChange={(event) =>
                        updateRow(row.id, { quantity: event.target.value })
                      }
                      disabled={!isEditable}
                    />
                  </Field>

                  <Field label="Jednotka" htmlFor={`${fieldPrefix}-unit-${index}`}>
                    <Input
                      id={`${fieldPrefix}-unit-${index}`}
                      name="unit"
                      value={row.unit}
                      onChange={(event) =>
                        updateRow(row.id, { unit: event.target.value })
                      }
                      disabled={!isEditable}
                    />
                  </Field>

                  <Field
                    label="Cena za jednotku"
                    className={isVatPayer ? undefined : "col-span-2 lg:col-span-1"}
                    htmlFor={`${fieldPrefix}-price-${index}`}
                    required
                  >
                    <Input
                      id={`${fieldPrefix}-price-${index}`}
                      name="unitPrice"
                      required
                      inputMode="decimal"
                      placeholder="0"
                      value={row.unitPrice}
                      onChange={(event) =>
                        updateRow(row.id, { unitPrice: event.target.value })
                      }
                      disabled={!isEditable}
                    />
                  </Field>

                  {isVatPayer ? (
                    <Field label="DPH %" htmlFor={`${fieldPrefix}-vat-${index}`}>
                      <Select
                        id={`${fieldPrefix}-vat-${index}`}
                        name="vatRate"
                        disabled={!isEditable}
                        value={row.vatRate}
                        onChange={(event) =>
                          updateRow(row.id, { vatRate: event.target.value })
                        }
                      >
                        {vatRatePresets.map((rate) => (
                          <option key={rate} value={rate}>
                            {rate} %
                          </option>
                        ))}
                        {vatRatePresets.includes(row.vatRate) ? null : (
                          <option value={row.vatRate}>{row.vatRate} %</option>
                        )}
                      </Select>
                    </Field>
                  ) : null}

                  <div className="col-span-2 flex items-end justify-end pb-0.5 lg:col-span-1">
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={() => removeRow(row.id)}
                      disabled={!isEditable || rows.length === 1}
                      aria-label={`Odebrat položku ${index + 1}`}
                    >
                      <Trash2 className="size-4" aria-hidden="true" />
                      <span className="lg:hidden">Odebrat položku</span>
                    </Button>
                  </div>
                </div>

                <p className="mt-2 text-right text-xs text-muted-foreground">
                  Řádek celkem:{" "}
                  <span className="font-medium text-foreground">
                    {formatCurrency(getRowTotal(row, isVatPayer))}
                  </span>
                </p>
              </div>
            ))}
          </div>

          <div className="ml-auto w-full max-w-sm space-y-2 border-t border-border pt-4 text-sm">
            {isVatPayer ? (
              <>
                <div className="flex justify-between">
                  <span className="text-muted-foreground">Mezisoučet</span>
                  <strong>{formatCurrency(totals.subtotal)}</strong>
                </div>
                <div className="flex justify-between">
                  <span className="text-muted-foreground">DPH</span>
                  <strong>{formatCurrency(totals.vat)}</strong>
                </div>
              </>
            ) : null}
            <div
              className={cn(
                "flex justify-between text-base",
                isVatPayer && "border-t border-border pt-2",
              )}
            >
              <span>Celkem</span>
              <strong>{formatCurrency(totals.total)}</strong>
            </div>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Doplňující údaje</CardTitle>
        </CardHeader>
        <CardContent>
          <div className="grid gap-4 md:grid-cols-2">
            <InputField
              label="Konstantní symbol"
              name="constantSymbol"
              defaultValue={values.constantSymbol}
              disabled={!isEditable}
            />
            <InputField
              label="Specifický symbol"
              name="specificSymbol"
              defaultValue={values.specificSymbol}
              disabled={!isEditable}
            />
            <TextareaField
              className="md:col-span-2"
              label="Poznámka"
              name="notes"
              placeholder="Např. Fakturujeme vám dle domluvy…"
              defaultValue={values.notes}
              disabled={!isEditable}
            />
          </div>
        </CardContent>

      </Card>
      {isEditable ? (
        <CardFooter className="flex-col items-stretch gap-4 rounded-xl border border-border bg-card sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-baseline justify-between gap-3 sm:block" aria-live="polite" aria-atomic="true">
            <span className="text-sm text-muted-foreground">Celkem k fakturaci</span>
            <strong className="text-xl tabular-nums sm:ml-3">{formatCurrency(totals.total)}</strong>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button asChild variant="outline">
              <Link href="/invoices">Zrušit</Link>
            </Button>
            <SubmitButton type="submit" pendingLabel="Ukládám fakturu…" className="flex-1 sm:flex-none">{submitLabel}</SubmitButton>
          </div>
        </CardFooter>
      ) : null}
    </form>
  );
}
