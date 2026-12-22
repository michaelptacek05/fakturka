import { moneyToCents, normalizeItemQuantity } from "@/lib/invoice-calculations";
import { MAX_IMPORT_ITEMS, MAX_IMPORT_ITEMS_PER_INVOICE } from "@/lib/import-limits";
import {
  isValidCzechAccountNumber,
  isValidIban,
} from "@/lib/spayd";

export type ValidationCode =
  | "account"
  | "amount"
  | "bank"
  | "csv"
  | "date"
  | "dic"
  | "email"
  | "format"
  | "iban"
  | "ico"
  | "importLimit"
  | "item"
  | "notfound"
  | "payment"
  | "quantity"
  | "required";

export class ValidationError extends Error {
  code: ValidationCode;

  constructor(code: ValidationCode, message: string) {
    super(message);
    this.code = code;
  }
}

export function getValidationCode(error: unknown): ValidationCode {
  return error instanceof ValidationError ? error.code : "required";
}

export function getValidationErrorParam(error: unknown) {
  return encodeURIComponent(getValidationCode(error));
}

export function getValidationMessage(error?: string | string[]) {
  switch (error) {
    case "account":
      return "Číslo účtu nemá platný český formát nebo neprošlo kontrolou.";
    case "amount":
      return "Zkontrolujte částky. Cena musí být nezáporné číslo a sazba DPH musí být mezi 0 a 100.";
    case "bank":
      return "Kód banky musí mít 4 číslice.";
    case "csv":
      return "Soubor se nepodařilo přečíst jako CSV. Zkontrolujte oddělovač a hlavičku.";
    case "date":
      return "Zkontrolujte data dokladu.";
    case "dic":
      return "DIČ nemá očekávaný formát.";
    case "email":
      return "E-mail nemá platný formát.";
    case "format":
      return "Formát čísla faktury musí obsahovat alespoň jeden znak # a jen běžné znaky.";
    case "iban":
      return "IBAN není platný.";
    case "ico":
      return "IČO nemá platný český formát.";
    case "item":
      return "Faktura musí mít alespoň jednu položku s názvem.";
    case "importLimit":
      return `Import překračuje limit ${MAX_IMPORT_ITEMS_PER_INVOICE} položek na fakturu nebo ${MAX_IMPORT_ITEMS} položek celkem. Rozdělte soubor na menší části.`;
    case "payment":
      return "Úhrada musí být kladná částka a nesmí překročit zbývající částku faktury.";
    case "quantity":
      return "Množství musí být kladné, menší než 1 000 000 000 a mít nejvýše 9 desetinných míst.";
    case "db":
      return "Databáze není dostupná. Zkuste to prosím znovu.";
    case "notfound":
      return "Záznam nebyl nalezen.";
    case "readonly":
      return "Zaplacenou nebo stornovanou fakturu už nelze upravit.";
    case "paidlock":
      return "Fakturu s evidovanou úhradou už nelze upravit. Nejdřív smažte platby.";
    case "required":
    case "validation":
      return "Zkontrolujte prosím povinné údaje.";
    default:
      return null;
  }
}

export function getRequiredFormString(
  formData: FormData,
  key: string,
  code: ValidationCode = "required",
) {
  const value = formData.get(key);

  if (typeof value !== "string" || value.trim().length === 0) {
    throw new ValidationError(code, `Pole ${key} je povinné.`);
  }

  return value.trim();
}

export function getOptionalFormString(formData: FormData, key: string) {
  const value = formData.get(key);
  return typeof value === "string" && value.trim().length > 0
    ? value.trim()
    : null;
}

export function normalizeDigits(value: string | null | undefined) {
  return value?.replace(/\D/g, "") || null;
}

function isValidCzechIco(value: string) {
  if (!/^\d{8}$/.test(value)) {
    return false;
  }

  const weights = [8, 7, 6, 5, 4, 3, 2];
  const sum = weights.reduce(
    (total, weight, index) => total + Number(value[index]) * weight,
    0,
  );
  const remainder = sum % 11;
  const checkDigit = remainder === 0 ? 1 : remainder === 1 ? 0 : 11 - remainder;

  return checkDigit === Number(value[7]);
}

export function normalizeIco(value: string | null | undefined, required = false) {
  const normalized = normalizeDigits(value);

  if (!normalized) {
    if (required) {
      throw new ValidationError("ico", "IČO je povinné.");
    }

    return null;
  }

  if (!isValidCzechIco(normalized)) {
    throw new ValidationError("ico", "IČO nemá platný český formát.");
  }

  return normalized;
}

export function normalizeDic(value: string | null | undefined) {
  if (!value?.trim()) {
    return null;
  }

  const normalized = value.replace(/\s/g, "").toUpperCase();

  if (!/^CZ[A-Z0-9]{8,12}$/.test(normalized)) {
    throw new ValidationError("dic", "DIČ nemá očekávaný formát.");
  }

  return normalized;
}

export function normalizeEmail(value: string | null | undefined) {
  if (!value?.trim()) {
    return null;
  }

  const normalized = value.trim().toLowerCase();

  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalized)) {
    throw new ValidationError("email", "E-mail nemá platný formát.");
  }

  return normalized;
}

export function normalizeBankCode(value: string) {
  const normalized = normalizeDigits(value) ?? "";

  if (!/^\d{4}$/.test(normalized)) {
    throw new ValidationError("bank", "Kód banky musí mít 4 číslice.");
  }

  return normalized;
}

export function normalizeAccountNumber(value: string, bankCode: string) {
  const normalized = value.replace(/\s/g, "");

  if (!/^(\d{1,6}-)?\d{2,10}$/.test(normalized)) {
    throw new ValidationError("account", "Číslo účtu nemá platný formát.");
  }

  if (!isValidCzechAccountNumber(normalized, bankCode)) {
    throw new ValidationError("account", "Číslo účtu neprošlo českou kontrolou.");
  }

  return normalized;
}

export function normalizeIban(value: string | null | undefined) {
  if (!value?.trim()) {
    return null;
  }

  const normalized = value.replace(/\s/g, "").toUpperCase();

  if (!isValidIban(normalized)) {
    throw new ValidationError("iban", "IBAN není platný.");
  }

  return normalized;
}

export function normalizeMoneyToCents(value: FormDataEntryValue | null) {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new ValidationError("amount", "Částka je povinná.");
  }

  const normalized = value.replace(/\s/g, "").replace(",", ".");
  const parsed = /^\+?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(normalized) ? Number(normalized) : NaN;

  if (!Number.isFinite(parsed) || parsed < 0 || parsed > 9_999_999_999.99) {
    throw new ValidationError("amount", "Částka musí být nezáporné číslo.");
  }

  return moneyToCents(parsed);
}

export function normalizeQuantity(value: FormDataEntryValue | null) {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new ValidationError("quantity", "Množství je povinné.");
  }

  try {
    return normalizeItemQuantity(value.replace(/\s/g, "").replace(",", "."));
  } catch {
    throw new ValidationError("quantity", "Množství je mimo podporovaný rozsah nebo přesnost.");
  }
}

export function normalizeVatRate(value: FormDataEntryValue | null) {
  if (typeof value !== "string" || value.trim().length === 0) {
    return 0;
  }

  const parsed = Number.parseFloat(value.replace(/\s/g, "").replace(",", "."));

  if (!Number.isFinite(parsed) || parsed < 0 || parsed > 100) {
    throw new ValidationError("amount", "Sazba DPH musí být mezi 0 a 100.");
  }

  return parsed;
}

/**
 * Celé nezáporné číslo z formuláře. Prázdná nebo nesmyslná hodnota spadne
 * na výchozí, hodnoty mimo rozsah se ořežou — u nastavení odvodů nechceme
 * kvůli překlepu shodit uložení celého profilu.
 */
export function normalizeWholeNumber(
  value: string | null | undefined,
  fallback: number,
  range: { max: number; min: number },
) {
  const parsed = Number.parseInt((value ?? "").replace(/\s/g, ""), 10);

  if (!Number.isFinite(parsed)) {
    return fallback;
  }

  return Math.min(Math.max(parsed, range.min), range.max);
}
