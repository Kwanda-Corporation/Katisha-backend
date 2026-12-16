import TravelRequirement, { ITravelRequirement } from '../models/TravelRequirement';
import {
  DEFAULT_ALSO_CARRY,
  DEFAULT_RULES,
  DESTINATIONS,
  DISCLAIMER,
  NATIONALITIES,
  NATIONALITY_EXCEPTIONS,
  NATIONALITY_GROUPS,
  REFERENCE_REVIEWED_AT,
  YELLOW_FEVER_ADVICE,
  defaultExceptionFor,
  defaultRuleFor,
  destinationByCode,
  groupsForNationality,
  nationalityByCode,
  pickMostFavourable,
  type NationalityGroup,
  type TravelRequirementRuleData,
} from '../data/travelRequirements';

const GROUP_ORDER: NationalityGroup[] = ['R', 'EAC', 'SADC', 'AF', 'INT'];

export interface PublicRequirement {
  passport: string;
  visaNeeded: 'No' | 'Yes' | 'Free';
  howToGet: string;
  /** True when the traveller may pay for the visa/entry permission on arrival. */
  payOnArrival: boolean;
  amount: string;
  feeUsd?: number | null;
  yellowFever: 'Required' | 'Recommended';
  officialUrl: string;
  notes?: string;
  verify: boolean;
  alsoCarry: string[];
}

/**
 * Whether the rule explicitly allows paying for the visa/permit on arrival.
 * Negated phrases ("no visa on arrival", "not available") must not count.
 */
export function allowsPayOnArrival(howToGet: string): boolean {
  const h = String(howToGet || '').toLowerCase();
  if (!h) return false;
  if (
    h.includes('no visa on arrival') ||
    h.includes('not available') ||
    h.includes('not offered')
  ) {
    return false;
  }
  return (
    h.includes('pay on arrival') ||
    h.includes('visa on arrival') ||
    h.includes('entry pass issued on arrival') ||
    h.includes('free entry pass on arrival')
  );
}

export interface LookupResult {
  nationality: {
    code: string;
    name: string;
    flag: string;
    groups: NationalityGroup[];
    groupLabels: string[];
  };
  destination: {
    code: string;
    name: string;
    flag: string;
    officialUrl: string;
  };
  requirement: PublicRequirement;
  groupUsed: NationalityGroup | null;
  groupUsedLabel: string | null;
  isException: boolean;
  isOverride: boolean;
  passportNote?: string;
  alsoCarry: string[];
  disclaimer: string;
  yellowFeverAdvice: string;
  lastReviewedAt: string;
  reviewNote: string;
}

interface OverrideLike {
  destinationCode: string;
  group: NationalityGroup;
  passport?: string;
  visaNeeded?: 'No' | 'Yes' | 'Free';
  howToGet?: string;
  amount?: string;
  feeUsd?: number | null;
  yellowFever?: 'Required' | 'Recommended';
  officialUrl?: string;
  notes?: string;
  verify?: boolean;
  alsoCarry?: string[];
}

function isEmpty(v: unknown): boolean {
  return v === undefined || v === null || (typeof v === 'string' && v.trim() === '');
}

/** Merge an admin override row onto a default rule (only provided fields win). */
function mergeRule(
  base: TravelRequirementRuleData,
  override?: OverrideLike | null,
): TravelRequirementRuleData {
  if (!override) return { ...base };
  const pick = <K extends keyof TravelRequirementRuleData>(key: K): TravelRequirementRuleData[K] => {
    const value = (override as any)[key];
    if (key === 'feeUsd') return (value === undefined ? base[key] : value) as any;
    if (key === 'verify') return (value === undefined ? base[key] : value) as any;
    return (isEmpty(value) ? base[key] : value) as any;
  };
  const merged: TravelRequirementRuleData = {
    ...base,
    passport: pick('passport'),
    visaNeeded: pick('visaNeeded'),
    howToGet: pick('howToGet'),
    amount: pick('amount'),
    feeUsd: pick('feeUsd'),
    yellowFever: pick('yellowFever'),
    officialUrl: pick('officialUrl'),
    notes: pick('notes'),
    verify: pick('verify'),
  };
  if (Array.isArray(override.alsoCarry) && override.alsoCarry.length > 0) {
    merged.alsoCarry = override.alsoCarry.filter((s) => !isEmpty(s));
  }
  return merged;
}

async function loadOverrides(): Promise<Map<string, ITravelRequirement>> {
  const map = new Map<string, ITravelRequirement>();
  try {
    const rows = await TravelRequirement.find().lean<ITravelRequirement[]>();
    for (const row of rows) {
      map.set(`${row.destinationCode}:${row.group}`, row);
    }
  } catch {
    // Requirements still work from the built-in defaults if the DB is down.
  }
  return map;
}

function toPublicRequirement(rule: TravelRequirementRuleData): PublicRequirement {
  return {
    passport: rule.passport,
    visaNeeded: rule.visaNeeded,
    howToGet: rule.howToGet,
    payOnArrival: allowsPayOnArrival(rule.howToGet),
    amount: rule.amount,
    feeUsd: rule.feeUsd ?? null,
    yellowFever: rule.yellowFever,
    officialUrl: rule.officialUrl,
    notes: rule.notes || undefined,
    verify: !!rule.verify,
    alsoCarry: rule.alsoCarry && rule.alsoCarry.length > 0 ? rule.alsoCarry : DEFAULT_ALSO_CARRY,
  };
}

export function getPublicOptions() {
  return {
    nationalities: NATIONALITIES,
    destinations: DESTINATIONS.map((d) => ({ code: d.code, name: d.name, flag: d.flag })),
    groups: NATIONALITY_GROUPS,
    defaultPassport: DEFAULT_RULES[0]?.passport,
    alsoCarry: DEFAULT_ALSO_CARRY,
    disclaimer: DISCLAIMER,
    yellowFeverAdvice: YELLOW_FEVER_ADVICE,
    lastReviewedAt: REFERENCE_REVIEWED_AT,
  };
}

export async function lookupRequirements(
  nationalityCodeInput?: string | null,
  destinationCodeInput?: string | null,
): Promise<{ ok: true; data: LookupResult } | { ok: false; error: string }> {
  const nationality = nationalityByCode(nationalityCodeInput);
  if (!nationality) return { ok: false, error: 'Please choose a valid nationality' };
  const destination = destinationByCode(destinationCodeInput);
  if (!destination) return { ok: false, error: 'Please choose a valid destination country' };

  const overrides = await loadOverrides();
  const dest = destination.code;

  // 1) Nationality-specific exceptions take precedence (Kenya eTA for Libya /
  //    Somalia, Tanzania US fee, Zambia Kenya exemption, Zimbabwe fee tier).
  const exception = defaultExceptionFor(dest, nationality.code);
  if (exception) {
    const fallbackGroup = nationality.groups[0];
    const fallback = defaultRuleFor(dest, fallbackGroup) || defaultRuleFor(dest, 'INT')!;
    const override = overrides.get(`${dest}:${fallbackGroup}`);
    const baseRule = mergeRule(fallback, override);
    const merged = mergeExceptionRule(baseRule, exception, destination.officialUrl);
    return {
      ok: true,
      data: buildLookup(nationality, destination, merged, null, true, !!override),
    };
  }

  // 2) Evaluate the effective rule for every group this nationality belongs to
  //    and pick the most favourable one.
  const groups = nationality.groups.filter((g) => defaultRuleFor(dest, g) || overrides.has(`${dest}:${g}`));
  const candidates: Array<{ group: NationalityGroup; rule: TravelRequirementRuleData; isOverride: boolean }> = [];
  for (const group of groups) {
    const fallback = defaultRuleFor(dest, group) || defaultRuleFor(dest, 'INT')!;
    const override = overrides.get(`${dest}:${group}`);
    candidates.push({ group, rule: mergeRule(fallback, override), isOverride: !!override });
  }
  const chosen = pickMostFavourable(
    candidates.map((c) => ({ group: c.group, rule: c.rule })),
    GROUP_ORDER,
  );
  if (!chosen) {
    const fallback = defaultRuleFor(dest, 'INT')!;
    return { ok: true, data: buildLookup(nationality, destination, fallback, 'INT', false, false) };
  }
  const chosenCandidate = candidates.find((c) => c.group === chosen.group)!;
  return {
    ok: true,
    data: buildLookup(nationality, destination, chosenCandidate.rule, chosen.group, false, chosenCandidate.isOverride),
  };
}

function buildLookup(
  nationality: NonNullable<ReturnType<typeof nationalityByCode>>,
  destination: NonNullable<ReturnType<typeof destinationByCode>>,
  rule: TravelRequirementRuleData,
  groupUsed: NationalityGroup | null,
  isException: boolean,
  isOverride: boolean,
): LookupResult {
  const groupLabels = nationality.groups.map(
    (g) => NATIONALITY_GROUPS.find((x) => x.code === g)?.label || g,
  );
  const eacLike = nationality.groups.includes('EAC') || nationality.groups.includes('R');
  return {
    nationality: {
      code: nationality.code,
      name: nationality.name,
      flag: nationality.flag,
      groups: nationality.groups,
      groupLabels,
    },
    destination: {
      code: destination.code,
      name: destination.name,
      flag: destination.flag,
      officialUrl: rule.officialUrl || destination.officialUrl,
    },
    requirement: toPublicRequirement(rule),
    groupUsed,
    groupUsedLabel: groupUsed
      ? NATIONALITY_GROUPS.find((x) => x.code === groupUsed)?.label || groupUsed
      : isException
        ? 'Nationality-specific rule'
        : null,
    isException,
    isOverride,
    passportNote: eacLike
      ? 'A national ID may be accepted for EAC citizens in some countries (Kenya, Rwanda) — passport recommended.'
      : undefined,
    alsoCarry: rule.alsoCarry && rule.alsoCarry.length > 0 ? rule.alsoCarry : DEFAULT_ALSO_CARRY,
    disclaimer: DISCLAIMER,
    yellowFeverAdvice: YELLOW_FEVER_ADVICE,
    lastReviewedAt: REFERENCE_REVIEWED_AT,
    reviewNote: 'Defaults are reviewed at least every 3 months and whenever a country announces a change.',
  };
}

export interface DestinationGroupRule {
  group: NationalityGroup;
  label: string;
  description: string;
  requirement: PublicRequirement;
  isOverridden: boolean;
}

export interface DestinationExceptionRule {
  nationalityCodes: string[];
  nationalityNames: string;
  requirement: PublicRequirement;
}

export interface DestinationRequirementsResult {
  destination: {
    code: string;
    name: string;
    flag: string;
    officialUrl: string;
  };
  groups: DestinationGroupRule[];
  exceptions: DestinationExceptionRule[];
  alsoCarry: string[];
  disclaimer: string;
  yellowFeverAdvice: string;
  lastReviewedAt: string;
  reviewNote: string;
}

function mergeExceptionRule(
  baseRule: TravelRequirementRuleData,
  exception: (typeof NATIONALITY_EXCEPTIONS)[number],
  destinationOfficialUrl: string,
): TravelRequirementRuleData {
  return {
    ...baseRule,
    passport: exception.passport ?? baseRule.passport,
    visaNeeded: exception.visaNeeded ?? baseRule.visaNeeded,
    howToGet: exception.howToGet ?? baseRule.howToGet,
    amount: exception.amount ?? baseRule.amount,
    feeUsd: exception.feeUsd === undefined ? baseRule.feeUsd : exception.feeUsd,
    yellowFever: exception.yellowFever ?? baseRule.yellowFever,
    officialUrl: exception.officialUrl ?? destinationOfficialUrl,
    notes: exception.notes ?? baseRule.notes,
    verify: exception.verify === undefined ? baseRule.verify : exception.verify,
  };
}

/**
 * All-group view for a destination. Used by the travel requirements viewer
 * and PDF now that booking no longer asks for nationality: shows what applies
 * to every nationality group (plus nationality-specific exceptions).
 */
export async function getDestinationRequirements(
  destinationCodeInput?: string | null,
): Promise<{ ok: true; data: DestinationRequirementsResult } | { ok: false; error: string }> {
  const destination = destinationByCode(destinationCodeInput);
  if (!destination) return { ok: false, error: 'Please choose a valid destination country' };
  const dest = destination.code;
  const overrides = await loadOverrides();

  const groups: DestinationGroupRule[] = GROUP_ORDER.map((group) => {
    const base = defaultRuleFor(dest, group) || defaultRuleFor(dest, 'INT')!;
    const override = overrides.get(`${dest}:${group}`);
    const effective = mergeRule(base, override);
    const info = NATIONALITY_GROUPS.find((g) => g.code === group);
    return {
      group,
      label: info?.label || group,
      description: info?.description || '',
      requirement: toPublicRequirement({
        ...effective,
        officialUrl: effective.officialUrl || destination.officialUrl,
      }),
      isOverridden: !!override,
    };
  });

  const exceptions: DestinationExceptionRule[] = NATIONALITY_EXCEPTIONS
    .filter((ex) => ex.destinationCode === dest)
    .map((ex) => {
      const fallbackGroup: NationalityGroup = 'INT';
      const base = mergeRule(
        defaultRuleFor(dest, fallbackGroup) || defaultRuleFor(dest, 'INT')!,
        overrides.get(`${dest}:${fallbackGroup}`),
      );
      const merged = mergeExceptionRule(base, ex, destination.officialUrl);
      const names = ex.nationalityCodes
        .map((code) => nationalityByCode(code)?.name || code)
        .join(', ');
      return {
        nationalityCodes: ex.nationalityCodes,
        nationalityNames: names,
        requirement: toPublicRequirement(merged),
      };
    });

  return {
    ok: true,
    data: {
      destination: {
        code: destination.code,
        name: destination.name,
        flag: destination.flag,
        officialUrl: destination.officialUrl,
      },
      groups,
      exceptions,
      alsoCarry: DEFAULT_ALSO_CARRY,
      disclaimer: DISCLAIMER,
      yellowFeverAdvice: YELLOW_FEVER_ADVICE,
      lastReviewedAt: REFERENCE_REVIEWED_AT,
      reviewNote: 'Defaults are reviewed at least every 3 months and whenever a country announces a change.',
    },
  };
}

/** Admin matrix: every destination × group with default, override and effective rule. */
export async function getAdminMatrix() {
  const overrides = await loadOverrides();
  const destinations = DESTINATIONS.map((dest) => ({
    code: dest.code,
    name: dest.name,
    flag: dest.flag,
    officialUrl: dest.officialUrl,
    groups: GROUP_ORDER.map((group) => {
      const base = defaultRuleFor(dest.code, group) || defaultRuleFor(dest.code, 'INT')!;
      const overrideRow = overrides.get(`${dest.code}:${group}`);
      const override = overrideRow
        ? {
            passport: overrideRow.passport,
            visaNeeded: overrideRow.visaNeeded,
            howToGet: overrideRow.howToGet,
            amount: overrideRow.amount,
            feeUsd: overrideRow.feeUsd,
            yellowFever: overrideRow.yellowFever,
            officialUrl: overrideRow.officialUrl,
            notes: overrideRow.notes,
            verify: overrideRow.verify,
            alsoCarry: overrideRow.alsoCarry,
            updatedAt: (overrideRow as any).updatedAt,
          }
        : null;
      const effective = mergeRule(base, overrideRow);
      return {
        group,
        defaultRule: toPublicRequirement(base),
        override,
        effective: toPublicRequirement(effective),
        isOverridden: !!overrideRow,
      };
    }),
  }));

  const exceptions = NATIONALITY_EXCEPTIONS.map((ex) => ({
    destinationCode: ex.destinationCode,
    destinationName: destinationByCode(ex.destinationCode)?.name || ex.destinationCode,
    nationalityCodes: ex.nationalityCodes,
    nationalityNames: ex.nationalityCodes
      .map((code) => nationalityByCode(code)?.name || code)
      .join(', '),
    ...toPublicRequirement({
      ...defaultRuleFor(ex.destinationCode, 'INT')!,
      ...ex,
      destinationCode: ex.destinationCode,
      group: 'INT',
      officialUrl: ex.officialUrl || destinationByCode(ex.destinationCode)?.officialUrl || '',
    }),
  }));

  return {
    destinations,
    groups: NATIONALITY_GROUPS,
    alsoCarry: DEFAULT_ALSO_CARRY,
    disclaimer: DISCLAIMER,
    yellowFeverAdvice: YELLOW_FEVER_ADVICE,
    lastReviewedAt: REFERENCE_REVIEWED_AT,
    exceptions,
  };
}

export async function upsertOverride(
  destinationCodeInput: string,
  groupInput: string,
  payload: OverrideLike,
  userId?: string,
): Promise<{ ok: true; data: ReturnType<typeof toPublicRequirement> } | { ok: false; error: string }> {
  const dest = destinationByCode(destinationCodeInput);
  if (!dest) return { ok: false, error: 'Unknown destination country' };
  const group = String(groupInput || '').trim().toUpperCase() as NationalityGroup;
  if (!GROUP_ORDER.includes(group)) return { ok: false, error: 'Unknown nationality group' };
  const base = defaultRuleFor(dest.code, group) || defaultRuleFor(dest.code, 'INT')!;

  if (payload.visaNeeded !== undefined && !['No', 'Yes', 'Free'].includes(payload.visaNeeded)) {
    return { ok: false, error: 'Visa needed must be No, Yes or Free' };
  }
  if (payload.yellowFever !== undefined && !['Required', 'Recommended'].includes(payload.yellowFever)) {
    return { ok: false, error: 'Yellow fever must be Required or Recommended' };
  }
  if (payload.officialUrl !== undefined && payload.officialUrl && !/^https?:\/\//i.test(payload.officialUrl.trim())) {
    return { ok: false, error: 'Official website must start with http:// or https://' };
  }

  const update: Record<string, any> = {
    destinationCode: dest.code,
    group,
  };
  if (userId) update.updatedBy = userId;
  const fields: Array<keyof OverrideLike> = [
    'passport', 'visaNeeded', 'howToGet', 'amount', 'feeUsd',
    'yellowFever', 'officialUrl', 'notes', 'verify', 'alsoCarry',
  ];
  for (const field of fields) {
    if (Object.prototype.hasOwnProperty.call(payload, field) && payload[field] !== undefined) {
      update[field] = payload[field];
    }
  }
  if (typeof update.officialUrl === 'string') update.officialUrl = update.officialUrl.trim();
  if (Array.isArray(update.alsoCarry)) {
    update.alsoCarry = update.alsoCarry.map((s: any) => String(s).trim()).filter(Boolean);
  }

  const saved = await TravelRequirement.findOneAndUpdate(
    { destinationCode: dest.code, group },
    { $set: update },
    { new: true, upsert: true, runValidators: true, setDefaultsOnInsert: true },
  ).lean<ITravelRequirement>();

  return { ok: true, data: toPublicRequirement(mergeRule(base, saved)) };
}

export async function resetOverride(destinationCodeInput: string, groupInput: string): Promise<boolean> {
  const dest = destinationByCode(destinationCodeInput);
  const group = String(groupInput || '').trim().toUpperCase();
  if (!dest || !GROUP_ORDER.includes(group as NationalityGroup)) return false;
  await TravelRequirement.deleteOne({ destinationCode: dest.code, group });
  return true;
}
