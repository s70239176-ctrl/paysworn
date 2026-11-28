// Altana spend periods, computed exactly as the account does: fixed on the UTC clock, weeks start
// Monday (mirrors @altananetwork/sdk startOfSpendPeriod; enum order = GuardedExecutor.SpendPeriod).
export const PERIODS = ["minute", "hour", "day", "week", "month", "year"] as const;
export type PeriodName = (typeof PERIODS)[number];

export function periodStart(t: number, period: number): number {
  const d = new Date(t * 1000);
  switch (period) {
    case 0: return t - (t % 60);
    case 1: return t - (t % 3600);
    case 2: return t - (t % 86400);
    case 3: { const day = t - (t % 86400); return day - ((d.getUTCDay() + 6) % 7) * 86400; }
    case 4: return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1) / 1000;
    case 5: return Date.UTC(d.getUTCFullYear(), 0, 1) / 1000;
    default: throw new Error(`unknown spend period ${period}`);
  }
}

export function nextPeriodStart(t: number, period: number): number {
  const s = periodStart(t, period);
  const d = new Date(s * 1000);
  switch (period) {
    case 0: return s + 60;
    case 1: return s + 3600;
    case 2: return s + 86400;
    case 3: return s + 7 * 86400;
    case 4: return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1) / 1000;
    case 5: return Date.UTC(d.getUTCFullYear() + 1, 0, 1) / 1000;
    default: throw new Error(`unknown spend period ${period}`);
  }
}
