/**
 * Hero safety: SOS and "report a problem" incidents.
 * Shared by the API (validation, priorities, ticket mapping) and the portals (icons, order, labels).
 */

export const INCIDENT_TYPES = [
  'SOS', 'ACCIDENT', 'ROBBERY', 'HEALTH', 'CUSTOMER_AGGRESSIVE', 'VEHICLE_BREAKDOWN', 'PARCEL_DAMAGED', 'ADDRESS_PROBLEM', 'OTHER',
] as const;
export type IncidentType = (typeof INCIDENT_TYPES)[number];

/**
 * OPEN → ACKNOWLEDGED (Ops saw it) → RESOLVED (Ops closed it with a note).
 * CANCELLED = the hero said "I'm safe" / withdrew the report before Ops resolved it.
 */
export const INCIDENT_STATUSES = ['OPEN', 'ACKNOWLEDGED', 'RESOLVED', 'CANCELLED'] as const;
export type IncidentStatus = (typeof INCIDENT_STATUSES)[number];

/** Still needs someone at Ops. */
export const ACTIVE_INCIDENT_STATUSES: readonly IncidentStatus[] = ['OPEN', 'ACKNOWLEDGED'];
export const isIncidentActive = (s: IncidentStatus) => ACTIVE_INCIDENT_STATUSES.includes(s);

export type IncidentPriority = 'URGENT' | 'HIGH' | 'MEDIUM';

/** How fast Ops must react. Personal-safety incidents are always URGENT. */
export const INCIDENT_PRIORITY: Readonly<Record<IncidentType, IncidentPriority>> = {
  SOS: 'URGENT',
  ACCIDENT: 'URGENT',
  ROBBERY: 'URGENT',
  HEALTH: 'URGENT',
  CUSTOMER_AGGRESSIVE: 'HIGH',
  VEHICLE_BREAKDOWN: 'HIGH',
  PARCEL_DAMAGED: 'MEDIUM',
  ADDRESS_PROBLEM: 'MEDIUM',
  OTHER: 'MEDIUM',
};

/** Sort rank for Ops lists (lower = first): SOS, then the other urgent ones, then the rest. */
export function incidentRank(type: IncidentType): number {
  if (type === 'SOS') return 0;
  return { URGENT: 1, HIGH: 2, MEDIUM: 3 }[INCIDENT_PRIORITY[type]];
}

/** Types a hero picks in "Report a problem" (SOS has its own press-and-hold button). */
export const REPORTABLE_INCIDENT_TYPES: readonly IncidentType[] = INCIDENT_TYPES.filter((t) => t !== 'SOS');

/** Emergency numbers in Egypt (overridable in Settings → Safety). */
export const EGYPT_POLICE_NUMBER = '122';
export const EGYPT_AMBULANCE_NUMBER = '123';
