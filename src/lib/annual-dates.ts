const annualDateFormatter = new Intl.DateTimeFormat("cs-CZ", {
  day: "2-digit",
  month: "2-digit",
  year: "numeric",
  timeZone: "UTC",
});

export function formatAnnualDate(date: Date) {
  return annualDateFormatter.format(date);
}

export function startOfUtcDay(date: Date): Date {
  const day = new Date(date);
  day.setUTCHours(0, 0, 0, 0);
  return day;
}

function anniversaryInYear(anchor: Date, year: number): Date {
  const month = anchor.getUTCMonth();
  const anniversary = startOfUtcDay(anchor);
  anniversary.setUTCFullYear(year);

  if (anniversary.getUTCMonth() !== month) {
    // Přetečení z 29. února na 1. března v nepřestupném roce.
    anniversary.setUTCDate(0);
  }

  return anniversary;
}

/** První výročí po původním datu a zároveň po kalendářním dni `after` v UTC. */
export function nextAnnualIssueDate(anchor: Date, after: Date): Date {
  const year = Math.max(anchor.getUTCFullYear() + 1, after.getUTCFullYear());
  const anniversary = anniversaryInYear(anchor, year);
  return anniversary > after ? anniversary : anniversaryInYear(anchor, year + 1);
}
