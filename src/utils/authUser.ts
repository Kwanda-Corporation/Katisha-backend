/**
 * Helpers for shaping a `User` document into the public auth payload sent to
 * the frontend. Kept in one place so the new `roles[]` array is never missed
 * on one branch of the login/register/refresh flows.
 */

const DEFAULT_ROLES = ['user'];

/**
 * The authoritative role list for a user document. Falls back to `[role]` for
 * documents created before the multi-role backfill.
 */
export function effectiveRoles(user: {
  role?: string | null;
  roles?: string[] | null;
}): string[] {
  const roles = Array.isArray(user.roles) && user.roles.length > 0
    ? user.roles.filter(Boolean)
    : [];

  if (roles.length > 0) return roles;
  return user.role ? [user.role] : DEFAULT_ROLES;
}

export interface AuthUserPayload {
  id: unknown;
  username?: string;
  name: string;
  email?: string;
  phone?: string;
  role: string;
  roles: string[];
  language?: string;
  agency?: unknown;
  loyaltyPoints?: number;
  freeTickets?: number;
  bookingCount?: number;
  promoterCode?: string;
  promoterStatus?: string;
}

/**
 * Build the base user payload. Call sites spread in the extra fields they
 * need (`agency`, loyalty counters, …).
 */
export function toAuthUser(user: any): AuthUserPayload {
  return {
    id: user._id,
    username: user.username,
    name: user.name,
    email: user.email,
    phone: user.phone,
    role: user.role,
    roles: effectiveRoles(user),
    language: user.language,
    promoterCode: user.promoterCode,
    promoterStatus: user.promoterStatus,
  };
}

/** Grant a role, keeping the legacy `role` field as the primary value. */
export function withRole<T extends { role: string; roles?: string[] }>(user: T, role: string): T {
  const roles = effectiveRoles(user as any);
  if (roles.includes(role)) return user;
  user.roles = [...roles, role];
  return user;
}
