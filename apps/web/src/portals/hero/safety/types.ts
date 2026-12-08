import type { IncidentPriority, IncidentStatus, IncidentType } from '@goturtle/shared';

/** GET /hero/incidents item (what the hero sees about their own report). */
export interface HeroIncident {
  id: string;
  code: string;
  type: IncidentType;
  status: IncidentStatus;
  priority: IncidentPriority;
  note: string | null;
  photoUrl: string | null;
  order: { id: string; trackingNumber: string } | null;
  lastPositionAt: string | null;
  createdAt: string;
  acknowledgedAt: string | null;
  resolvedAt: string | null;
  cancelledAt: string | null;
  resolutionNote: string | null;
  /** Only on create: an open SOS / the same clientRef was returned instead of a new report. */
  reused?: boolean;
}

/** GET /hero/incidents/contacts */
export interface SafetyContacts {
  opsPhone: string | null;
  hubPhone: string | null;
  policeNumber: string;
  ambulanceNumber: string;
  locationIntervalSeconds: number;
}

export const DEFAULT_CONTACTS: SafetyContacts = { opsPhone: null, hubPhone: null, policeNumber: '122', ambulanceNumber: '123', locationIntervalSeconds: 15 };

/** A random id that makes a resent report idempotent on the server. */
export const newClientRef = () => `h${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
