import type { Client, Prisma } from "@/generated/prisma/client";
import { getOptionalFormString, getRequiredFormString, normalizeDic, normalizeEmail, normalizeIco, ValidationError } from "@/lib/validation";

export function buildClientData(formData: FormData) {
  return {
    city: getRequiredFormString(formData, "clientCity"),
    companyName: getRequiredFormString(formData, "clientName"),
    country: getOptionalFormString(formData, "clientCountry") ?? "Česká republika",
    dic: normalizeDic(getOptionalFormString(formData, "clientDic")),
    email: normalizeEmail(getOptionalFormString(formData, "clientEmail")),
    fullName: null,
    ico: normalizeIco(getOptionalFormString(formData, "clientIco")),
    phone: getOptionalFormString(formData, "clientPhone"),
    postalCode: getRequiredFormString(formData, "clientPostalCode"),
    street: getRequiredFormString(formData, "clientStreet"),
  };
}

type ClientDetails = Pick<Client,
  "companyName" | "fullName" | "city" | "street" | "postalCode" | "country" | "ico" | "dic" | "email"
>;

/** I v adresáři mohou být po importu neúplné údaje. Kontrolujeme je při každém vystavení. */
export function buildStoredClientSnapshot(client: ClientDetails) {
  const clientName = client.companyName?.trim() || client.fullName?.trim();
  if (!clientName || !client.street.trim() || !client.city.trim() || !client.postalCode.trim()) {
    throw new ValidationError("required", "Doplňte jméno a adresu odběratele.");
  }

  return {
    clientCity: client.city.trim(),
    clientCountry: client.country.trim() || "Česká republika",
    clientDic: normalizeDic(client.dic),
    clientEmail: normalizeEmail(client.email),
    clientIco: normalizeIco(client.ico),
    clientName,
    clientPostalCode: client.postalCode.trim(),
    clientStreet: client.street.trim(),
  };
}

export async function resolveInvoiceClient(
  tx: Prisma.TransactionClient,
  profileId: string,
  clientId: string | null,
  formData: FormData,
) {
  // Výběr z adresáře je jednoznačný i bez IČO a e-mailu. Starý formulář
  // nesmí přepsat mezitím upravený kontakt ani znovu založit smazaný.
  if (clientId !== null) {
    const client = await tx.client.findFirst({ where: { id: clientId, profileId } });
    if (!client) throw new ValidationError("notfound", "Odběratel nebyl nalezen.");
    return client;
  }

  const data = buildClientData(formData);
  const lookup = [
    ...(data.ico ? [{ ico: data.ico }] : []),
    ...(data.email ? [{ email: data.email }] : []),
  ];
  const existing = lookup.length
    ? await tx.client.findFirst({ select: { id: true }, where: { profileId, OR: lookup } })
    : null;
  return existing
    ? tx.client.update({ data, where: { id: existing.id } })
    : tx.client.create({ data: { ...data, profileId } });
}
