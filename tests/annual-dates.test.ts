import { describe, expect, it } from "vitest";

import { nextAnnualIssueDate } from "@/lib/annual-dates";

describe("výročí vystavení faktury", () => {
  it.each([
    ["2026-09-01", "2026-01-01", "2027-09-01"],
    ["2026-09-01", "2026-09-01", "2027-09-01"],
    ["2026-09-01", "2027-08-31T23:59:59Z", "2027-09-01"],
    ["2026-09-01", "2027-09-01T23:59:59Z", "2028-09-01"],
    ["2026-09-01", "2030-10-01", "2031-09-01"],
    ["2024-02-29", "2024-02-29", "2025-02-28"],
    ["2024-02-29", "2027-02-28", "2028-02-29"],
    ["2096-02-29", "2099-02-28", "2100-02-28"],
    ["2026-09-01T23:00:00-02:00", "2027-09-02T00:30:00+02:00", "2027-09-02"],
  ])("pro kotvu %s a den %s vrátí %s", (anchor, after, expected) => {
    expect(nextAnnualIssueDate(new Date(anchor), new Date(after))).toEqual(new Date(expected));
  });
});
