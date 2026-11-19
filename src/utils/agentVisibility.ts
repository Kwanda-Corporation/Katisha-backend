import User from '../models/User';

/**
 * Agents come in two shapes:
 *  - Agency-bound (a `User` with `role/roles` containing `agent` and an
 *    `agency`): they see only their own agency's bookings.
 *  - Independent (agency-less): they see the bookings of every agency that has
 *    no agency-bound agent of its own.
 *
 * This module is the single source of truth for that split so the booking feed,
 * the dashboard and the live new-booking notification all agree.
 */

const AGENT_ROLE_MATCH = { $or: [{ role: 'agent' }, { roles: 'agent' }] };

/** ObjectIds of every agency that already has at least one dedicated agent. */
async function agenciesWithDedicatedAgents(): Promise<any[]> {
  return User.distinct('agency', {
    $and: [AGENT_ROLE_MATCH, { agency: { $exists: true, $ne: null } }],
  });
}

/**
 * Returns the Mongo filter an agent should apply to `Booking.find` to see their
 * bookings. Spread extra filters (status, date, …) on top of the result.
 */
export async function agencyFilterForAgent(agent: {
  agency?: any;
}): Promise<Record<string, any>> {
  if (agent.agency) {
    return { agency: agent.agency };
  }
  const withAgents = await agenciesWithDedicatedAgents();
  return { agency: { $nin: withAgents } };
}

/**
 * Once an agent confirms "I have seen this booking", that agent owns the next
 * step (issuing the physical ticket + uploading its photo). The booking must
 * disappear from every other agent's feed so two agents never work on the same
 * ticket.
 *
 * `agentSeenBy` records the claim. Rows flagged as seen before the field existed
 * (no `agentSeenBy`) stay visible so no legacy booking gets orphaned.
 */
export function agentClaimFilter(agentId: any): Record<string, any> {
  return {
    $or: [
      { agentSeen: { $ne: true } },
      { agentSeenBy: { $exists: false } },
      { agentSeenBy: null },
      { agentSeenBy: agentId },
    ],
  };
}

/**
 * The agents to notify live about a booking: the booking agency's dedicated
 * agent(s) if any, otherwise every independent agent.
 */
export async function agentsForBooking(agencyId: any): Promise<any[]> {
  if (!agencyId) return [];

  const dedicated = await User.find({
    $and: [AGENT_ROLE_MATCH, { agency: agencyId }],
  }).select('_id agency');

  if (dedicated.length > 0) return dedicated;

  return User.find({
    $and: [
      AGENT_ROLE_MATCH,
      { $or: [{ agency: null }, { agency: { $exists: false } }] },
    ],
  }).select('_id agency');
}
