export type PlanKey = 'starter' | 'solo' | 'agency' | 'team';
export type PaidPlanKey = Exclude<PlanKey, 'starter'>;

export interface PlanDefinition {
  key: PlanKey;
  label: string;
  maxPages: number;
  monthlyAiLimit: number;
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
    priceInrPaise: 0,
    priceInrDisplay: '₹0/mo',
    priceUsdDisplay: '$0/mo',
  },
  solo: {
    key: 'solo',
    label: 'Solo',
    maxPages: 15,
    monthlyAiLimit: 500,
    priceInrPaise: 249900,
    priceInrDisplay: '₹2,499/mo',
    priceUsdDisplay: '$29/mo',
  },
  agency: {
    key: 'agency',
    label: 'Agency',
    maxPages: 50,
    monthlyAiLimit: 2000,
    priceInrPaise: 579900,
    priceInrDisplay: '₹5,799/mo',
    priceUsdDisplay: '$69/mo',
  },
  team: {
    key: 'team',
    label: 'Team',
    maxPages: 150,
    monthlyAiLimit: 6000,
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
