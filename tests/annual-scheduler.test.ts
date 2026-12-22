import { PHASE_PRODUCTION_BUILD, PHASE_PRODUCTION_SERVER } from "next/constants";
import { afterEach, expect, it, vi } from "vitest";

import { register } from "@/instrumentation";

const check = vi.hoisted(() => vi.fn());
vi.mock("#annual-invoices", () => ({ processAnnualInvoices: check }));

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

it("kontrolu spustí jen na serveru a po chybě ji za 15 minut zopakuje", async () => {
  vi.useFakeTimers();
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  check.mockRejectedValueOnce(new Error("Citlivé podrobnosti")).mockResolvedValue(undefined);
  vi.stubEnv("DATABASE_URL", "test");
  vi.stubEnv("NEXT_RUNTIME", "nodejs");
  vi.stubEnv("NEXT_PHASE", PHASE_PRODUCTION_BUILD);
  register();
  vi.stubEnv("NEXT_PHASE", PHASE_PRODUCTION_SERVER);
  vi.stubEnv("NEXT_RUNTIME", "edge");
  register();
  await vi.dynamicImportSettled();
  expect(check).not.toHaveBeenCalled();

  vi.stubEnv("NEXT_RUNTIME", "nodejs");
  register();
  register();
  await vi.dynamicImportSettled();
  expect(check).toHaveBeenCalledOnce();
  expect(log.mock.calls).toEqual([["Kontrolu ročních faktur se nepodařilo dokončit."]]);
  await vi.advanceTimersByTimeAsync(15 * 60 * 1000);
  await vi.dynamicImportSettled();
  expect(check).toHaveBeenCalledTimes(2);
  expect(vi.getTimerCount()).toBe(1);
});
