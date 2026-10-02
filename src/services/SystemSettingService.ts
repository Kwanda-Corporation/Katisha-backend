import SystemSetting from '../models/SystemSetting';

export const PROMOTER_SETTINGS = {
  ENABLED: 'promoter_enabled',
  COMMISSION_RATE: 'promoter_commission_rate',
  MIN_PAYOUT: 'promoter_min_payout',
  AUTO_APPROVE: 'promoter_auto_approve',
  PAYOUT_MIN_DAYS: 'promoter_payout_min_days',
  PAYOUT_ENABLED: 'promoter_payout_enabled',
} as const;

/** Defaults mirror `SEED_SETTINGS` in src/seeds/seed-data.ts. */
export const PROMOTER_DEFAULTS = {
  [PROMOTER_SETTINGS.ENABLED]: true,
  [PROMOTER_SETTINGS.AUTO_APPROVE]: false,
  [PROMOTER_SETTINGS.COMMISSION_RATE]: 10,
  [PROMOTER_SETTINGS.MIN_PAYOUT]: 5000,
  [PROMOTER_SETTINGS.PAYOUT_MIN_DAYS]: 7,
  [PROMOTER_SETTINGS.PAYOUT_ENABLED]: false,
} as const;

export const PROMOTER_DEFAULT_COMMISSION_RATE = 10;
export const PROMOTER_DEFAULT_MIN_PAYOUT = 5000;
export const PROMOTER_DEFAULT_PAYOUT_MIN_DAYS = 7;

export function isPromoterProgramEnabled(): Promise<boolean> {
  return getSetting<boolean>(PROMOTER_SETTINGS.ENABLED, true).then(v => v !== false);
}

/**
 * Get a system setting value with an optional fallback.
 */
export async function getSetting<T = any>(key: string, fallback?: T): Promise<T | undefined> {
  try {
    const doc = await SystemSetting.findOne({ key });
    if (doc !== null && doc.value !== undefined && doc.value !== null) return doc.value as T;
  } catch {}
  return fallback;
}

/**
 * Set a system setting (create/update).
 */
export async function setSetting(key: string, value: any, description?: string) {
  await SystemSetting.findOneAndUpdate(
    { key },
    { $set: { value, description } },
    { upsert: true, new: true, setDefaultsOnInsert: true }
  );
}
