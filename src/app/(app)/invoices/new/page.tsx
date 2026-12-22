import { requireSession } from "@/lib/auth-session";
import Link from "next/link";
import { ArrowLeft } from "lucide-react";

import { createInvoice } from "@/app/actions";
import { InvoiceForm, type StoredClient } from "@/components/invoices/invoice-form";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { PageHeader } from "@/components/ui/page-header";
import { VatPayerStatus } from "@/generated/prisma/enums";
import { addDays, formatDateInput } from "@/lib/format";
import { buildStoredClientSnapshot } from "@/lib/invoice-client";
import { prisma } from "@/lib/prisma";
import { getValidationMessage, ValidationError } from "@/lib/validation";

export const dynamic = "force-dynamic";

type ClientSelection =
  | { kind: "found"; client: StoredClient }
  | { kind: "error"; message: string; editClientHref?: string };

async function getProfile() {
  try {
    return await prisma.userProfile.findFirst({
      select: { id: true, vatPayerStatus: true },
      orderBy: { createdAt: "asc" },
    });
  } catch {
    return null;
  }
}

async function getSelectedClient(
  profileId: string | undefined,
  clientId: string | string[],
): Promise<ClientSelection> {
  const missingClient = { kind: "error", message: "Vybraný odběratel nebyl nalezen." } as const;
  if (!profileId || typeof clientId !== "string" || !clientId.trim()) {
    return missingClient;
  }

  let client;
  try {
    client = await prisma.client.findFirst({ where: { id: clientId, profileId } });
  } catch {
    return { kind: "error", message: "Odběratele se nepodařilo načíst. Zkuste to znovu." };
  }

  if (!client) return missingClient;

  try {
    return {
      kind: "found",
      client: {
        id: client.id,
        ...buildStoredClientSnapshot(client),
        clientPhone: client.phone,
      },
    };
  } catch (error) {
    if (!(error instanceof ValidationError)) throw error;

    return {
      kind: "error",
      message: `Před vystavením faktury opravte údaje odběratele. ${error.message}`,
      editClientHref: `/clients/${encodeURIComponent(client.id)}`,
    };
  }
}

function getErrorMessage(error?: string | string[]) {
  if (error === "db") {
    return "Fakturu se nepodařilo uložit, protože databáze není dostupná.";
  }

  return getValidationMessage(error);
}

export default async function NewInvoicePage({
  searchParams,
}: {
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}) {
  await requireSession();
  const params = await searchParams;
  const profile = await getProfile();
  const selectedClient = params?.clientId !== undefined
    ? await getSelectedClient(profile?.id, params.clientId)
    : undefined;
  const issueDate = new Date();
  const errorMessage = getErrorMessage(params?.error);

  return (
    <div className="mx-auto w-full max-w-6xl space-y-6 px-4 py-8 sm:px-6 lg:px-8">
      <PageHeader
        title="Nová faktura"
        description="Číslo faktury a variabilní symbol se doplní automaticky při uložení."
        actions={
          <Button asChild variant="outline">
            <Link href="/invoices">
              <ArrowLeft className="size-4" aria-hidden="true" />
              Zpět na faktury
            </Link>
          </Button>
        }
      />

      {errorMessage && selectedClient?.kind !== "error" ? (
        <Alert variant="destructive" title={errorMessage} />
      ) : null}

      {selectedClient?.kind === "error" ? (
        <Alert variant="destructive" title={selectedClient.message}>
          <div className="flex flex-wrap gap-x-4 gap-y-1">
            {selectedClient.editClientHref ? (
              <Link href={selectedClient.editClientHref}>Upravit odběratele</Link>
            ) : null}
            <Link href="/clients">Přejít do adresáře odběratelů</Link>
          </div>
        </Alert>
      ) : !profile ? (
        <Alert variant="warning" title="Nejdřív nastavte své OSVČ údaje">
          <p>
            Faktura potřebuje vaše fakturační a bankovní údaje dodavatele. Po
            uložení profilu se sem můžete vrátit.
          </p>
          <Button asChild size="sm" className="mt-3">
            <Link href="/settings/profile">Nastavit moje údaje</Link>
          </Button>
        </Alert>
      ) : (
        <InvoiceForm
          action={createInvoice}
          defaultIssueDate={formatDateInput(issueDate)}
          defaultDueDate={formatDateInput(addDays(issueDate, 14))}
          defaultTaxableSupplyDate={formatDateInput(issueDate)}
          isVatPayer={profile.vatPayerStatus === VatPayerStatus.PAYER}
          storedClient={selectedClient?.client}
          todayUtc={issueDate.toISOString().slice(0, 10)}
        />
      )}
    </div>
  );
}
