import { CronExpressionParser } from 'cron-parser';

export type PlanKey = 'starter' | 'solo' | 'agency' | 'team';
export type PaidPlanKey = Exclude<PlanKey, 'starter'>;

export interface PlanDefinition {
  key: PlanKey;
  label: string;
  maxPages: number;
  monthlyAiLimit: number;
  minCheckIntervalMinutes: number;
  maxManualRunsPerDay: number;
  maxChecksPerMonth: number;
  retentionDays: number;
  priceInrPaise: number;
  priceInrDisplay: string;
  priceUsdDisplay: string;
}

export const PLAN_CATALOG: Record<PlanKey, PlanDefinition> = {
  starter: {
    key: 'starter',
    label: 'Starter (Free)',
    maxPages: 3,
    monthlyAiLimit: 100,
    minCheckIntervalMinutes: 1440,
    maxManualRunsPerDay: 10,
    maxChecksPerMonth: 150,
    retentionDays: 7,
    priceInrPaise: 0,
    priceInrDisplay: '₹0/mo',
    priceUsdDisplay: '$0/mo',
  },
  solo: {
    key: 'solo',
    label: 'Solo',
    maxPages: 15,
    monthlyAiLimit: 500,
    minCheckIntervalMinutes: 60,
    maxManualRunsPerDay: 50,
    maxChecksPerMonth: 1500,
    retentionDays: 90,
    priceInrPaise: 249900,
    priceInrDisplay: '₹2,499/mo',
    priceUsdDisplay: '$29/mo',
  },
  agency: {
    key: 'agency',
    label: 'Agency',
    maxPages: 50,
    monthlyAiLimit: 2000,
    minCheckIntervalMinutes: 15,
    maxManualRunsPerDay: 200,
    maxChecksPerMonth: 8000,
    retentionDays: 90,
    priceInrPaise: 579900,
    priceInrDisplay: '₹5,799/mo',
    priceUsdDisplay: '$69/mo',
  },
  team: {
    key: 'team',
    label: 'Team',
    maxPages: 150,
    monthlyAiLimit: 6000,
    minCheckIntervalMinutes: 5,
    maxManualRunsPerDay: 500,
    maxChecksPerMonth: 30000,
    retentionDays: 90,
    priceInrPaise: 1099900,
    priceInrDisplay: '₹10,999/mo',
    priceUsdDisplay: '$129/mo',
  },
};

export function getPlanLimits(plan: string): PlanDefinition {
  if (plan === 'solo' || plan === 'agency' || plan === 'team') {
    return PLAN_CATALOG[plan];
  }
  return PLAN_CATALOG.starter;
}

export function validateScheduleInterval(
  scheduleCron: string,
  minIntervalMinutes: number,
  timezone = 'UTC',
): { valid: boolean; minGapMinutes?: number; nextRunAt?: Date; error?: string } {
  try {
    const expr = CronExpressionParser.parse(scheduleCron, {
      currentDate: new Date(),
      tz: timezone || 'UTC',
    });
    const times: number[] = [];
    for (let i = 0; i < 5; i += 1) {
      times.push(expr.next().toDate().getTime());
    }
    let minGapMs = Infinity;
    for (let i = 1; i < times.length; i += 1) {
      const gap = times[i]! - times[i - 1]!;
      if (gap < minGapMs) minGapMs = gap;
    }
    const minGapMinutes = minGapMs / 60_000;
    if (minGapMinutes < minIntervalMinutes) {
      return {
        valid: false,
        minGapMinutes,
        error: `Schedule interval (${minGapMinutes}m) is below plan minimum (${minIntervalMinutes}m)`,
      };
    }
    return { valid: true, minGapMinutes, nextRunAt: new Date(times[0]!) };
  } catch (err) {
    return { valid: false, error: err instanceof Error ? err.message : 'Invalid cron expression' };
  }
}
