import { requireSession } from "@/lib/auth-session";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft, FilePlus2, FolderPlus } from "lucide-react";

import { ClientForm } from "@/components/clients/client-form";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { PageHeader } from "@/components/ui/page-header";
import { formatAnnualDate, startOfUtcDay } from "@/lib/annual-dates";
import { prisma } from "@/lib/prisma";
import { getValidationMessage } from "@/lib/validation";

export const dynamic = "force-dynamic";

type ClientDetailPageProps = {
  params: Promise<{
    id: string;
  }>;
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
};

async function getClient(id: string) {
  try {
    return await prisma.client.findUnique({
      include: {
        _count: {
          select: { invoices: true, projects: true },
        },
        invoices: {
          where: { annualSchedule: { isNot: null } },
          select: {
            id: true,
            number: true,
            annualSchedule: { select: { nextIssueDate: true } },
          },
        },
      },
      where: { id },
    });
  } catch {
    return null;
  }
}

function getErrorMessage(error?: string | string[]) {
  if (error === "db") {
    return "Změny se nepodařilo uložit, protože databáze není dostupná.";
  }

  if (error === "delete") {
    return "Odběratele se nepodařilo smazat. Zkontrolujte, zda nemá vystavené faktury.";
  }

  return getValidationMessage(error);
}

export default async function ClientDetailPage({
  params,
  searchParams,
}: ClientDetailPageProps) {
  await requireSession();
  const { id } = await params;
  const client = await getClient(id);
  const query = await searchParams;
  const errorMessage = getErrorMessage(query?.error);

  if (!client) {
    notFound();
  }

  const invoiceCount = client._count.invoices;
  const projectCount = client._count.projects;
  const today = startOfUtcDay(new Date());

  return (
    <div className="mx-auto w-full max-w-5xl space-y-6 px-4 py-8 sm:px-6 lg:px-8">
      <PageHeader
        className="sm:flex-col xl:flex-row"
        title={client.companyName ?? client.fullName ?? "Detail odběratele"}
        description={[
          invoiceCount === 0
            ? "Zatím bez vystavených faktur."
            : `Vystavených faktur: ${invoiceCount}.`,
          projectCount > 0 ? `Projektů: ${projectCount}.` : null,
        ]
          .filter(Boolean)
          .join(" ")}
        actions={
          <>
            <Button asChild>
              <Link href={`/invoices/new?clientId=${encodeURIComponent(client.id)}`}>
                <FilePlus2 aria-hidden="true" />
                Nová faktura
              </Link>
            </Button>
            <Button asChild variant="outline">
              <Link href={`/projects/new?clientId=${client.id}`}>
                <FolderPlus className="size-4" aria-hidden="true" />
                Nový projekt
              </Link>
            </Button>
            {invoiceCount > 0 ? (
              <Button asChild variant="outline">
                <Link
                  href={`/invoices?q=${encodeURIComponent(
                    client.companyName ?? client.fullName ?? "",
                  )}`}
                >
                  Zobrazit faktury
                </Link>
              </Button>
            ) : null}
            <Button asChild variant="outline">
              <Link href="/clients">
                <ArrowLeft className="size-4" aria-hidden="true" />
                Zpět na adresář
              </Link>
            </Button>
          </>
        }
      />

      {query?.saved === "1" ? (
        <Alert variant="success" title="Změny odběratele byly uloženy." />
      ) : null}

      {errorMessage ? (
        <Alert variant="destructive" title={errorMessage} />
      ) : null}

      {invoiceCount > 0 ? (
        <Alert variant="info" title="Změna se nepromítne do vystavených faktur">
          Doklady si drží údaje odběratele z okamžiku vystavení, takže úprava
          adresáře nezmění už vytištěné faktury.
        </Alert>
      ) : null}

      {client.invoices.length > 0 ? (
        <Card>
          <CardHeader>
            <CardTitle>Aktivní roční opakování</CardTitle>
          </CardHeader>
          <CardContent>
            <ul className="divide-y divide-border text-sm">
              {client.invoices.map((invoice) => {
                const nextIssueDate = invoice.annualSchedule?.nextIssueDate;
                if (!nextIssueDate) return null;

                return (
                  <li key={invoice.id} className="space-y-1 py-2 first:pt-0 last:pb-0">
                    <div className="flex flex-wrap items-baseline justify-between gap-x-4">
                      <Link
                        href={`/invoices/${invoice.id}`}
                        className="wrap-anywhere font-medium text-primary underline underline-offset-4"
                      >
                        Poslední faktura {invoice.number}
                      </Link>
                      <p className="text-muted-foreground">
                        Další vystavení{" "}
                        <time dateTime={nextIssueDate.toISOString().slice(0, 10)}>
                          {formatAnnualDate(nextIssueDate)}
                        </time>
                      </p>
                    </div>
                    {nextIssueDate < today ? (
                      <p className="text-warning">Termín už uplynul. Zkontrolujte opakování na detailu faktury.</p>
                    ) : null}
                  </li>
                );
              })}
            </ul>
            <p className="mt-4 text-sm text-muted-foreground">
              Opakování můžete zastavit na detailu poslední faktury.
            </p>
          </CardContent>
        </Card>
      ) : null}

      <ClientForm
        clientId={client.id}
        defaultValues={{
          clientCity: client.city,
          clientCountry: client.country,
          clientDic: client.dic ?? "",
          clientEmail: client.email ?? "",
          clientIco: client.ico ?? "",
          clientName: client.companyName ?? client.fullName ?? "",
          clientPhone: client.phone ?? "",
          clientPostalCode: client.postalCode,
          clientStreet: client.street,
        }}
      />
    </div>
  );
}
