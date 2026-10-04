/**
 * Rwandan phone number normalization, shared by every endpoint that accepts a
 * phone number (promoter setup, login, profile completion).
 *
 * Users type numbers in whatever shape they are used to, and the frontend
 * `PhoneInput` adds a `+` and dial code. All of these are the same number:
 *
 *   788000007   0788000007   250788000007   +250788000007
 *   +250 788 000 007   (0788) 000-007   00250788000007
 *
 * All normalize to the canonical `250788000007`. Callers must treat the
 * canonical form as the single stored representation so that lookups and
 * duplicate checks agree regardless of how the number was typed.
 */

/** Rwanda's only mobile-money prefixes. */
const RW_LOCAL_PREFIXES = /^7[2389]\d{7}$/;
const RW_DIAL_CODE = '250';

/**
 * Strip everything that is not a digit. Also drops a leading `00` international
 * prefix, which would otherwise survive `+`/space stripping.
 */
function digitsOnly(raw: unknown): string {
  let value = String(raw ?? '').replace(/\D/g, '');
  while (value.startsWith('00')) value = value.slice(2);
  return value;
}

/**
 * Convert any accepted spelling to the canonical `250XXXXXXXXX` form.
 * Returns `undefined` when the input is not a valid Rwandan mobile number.
 */
export function normalizeRwPhone(raw: unknown): string | undefined {
  let value = digitsOnly(raw);
  if (!value) return undefined;

  // International form without the `+`, e.g. `250788000007`.
  if (value.startsWith(RW_DIAL_CODE)) value = value.slice(RW_DIAL_CODE.length);

  // Local form with a trunk `0`, e.g. `0788000007`.
  if (value.startsWith('0')) value = value.replace(/^0+/, '');

  // 9-digit local number starting with 7/2/3/8/9.
  if (RW_LOCAL_PREFIXES.test(value)) return RW_DIAL_CODE + value;

  return undefined;
}

/** Boolean form of {@link normalizeRwPhone}. */
export function isValidRwPhone(raw: unknown): boolean {
  return normalizeRwPhone(raw) !== undefined;
}

/**
 * Every spelling of a number that may already exist in the database, so a
 * duplicate check or a lookup still matches legacy rows stored before this
 * normalization existed (some were saved with a leading `+`, some with a
 * trunk `0`).
 */
export function rwPhoneLookupVariants(raw: unknown): string[] {
  const canonical = normalizeRwPhone(raw);
  if (!canonical) return [];

  const local = canonical.slice(RW_DIAL_CODE.length);
  return [...new Set([canonical, `+${canonical}`, local, `0${local}`])];
}

/**
 * Mongo filter matching any stored spelling of the number.
 */
export function rwPhoneFilter(raw: unknown): Record<string, unknown> {
  const variants = rwPhoneLookupVariants(raw);
  if (variants.length === 0) return { __invalidPhone: true };
  return { $in: variants };
}