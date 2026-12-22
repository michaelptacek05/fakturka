import { PHASE_PRODUCTION_BUILD } from "next/constants";

const ANNUAL_CHECK_INTERVAL_MS = 15 * 60 * 1000;
let annualCheckStarted = false;

async function checkAnnualInvoices() {
  try {
    const { processAnnualInvoices } = await import("#annual-invoices");
    await processAnnualInvoices();
  } catch {
    console.error("Kontrolu ročních faktur se nepodařilo dokončit.");
  } finally {
    setTimeout(checkAnnualInvoices, ANNUAL_CHECK_INTERVAL_MS).unref();
  }
}

export function register() {
  if (
    process.env.NEXT_RUNTIME !== "nodejs" ||
    process.env.NEXT_PHASE === PHASE_PRODUCTION_BUILD ||
    !process.env.DATABASE_URL ||
    annualCheckStarted
  ) return;

  annualCheckStarted = true;
  void checkAnnualInvoices();
}
