import type { IncidentPriority, IncidentStatus, IncidentType } from '@goturtle/shared';

/** GET /incidents row (staff view). */
export interface IncidentRow {
  id: string;
  code: string;
  type: IncidentType;
  status: IncidentStatus;
  priority: IncidentPriority;
  note: string | null;
  photoUrl: string | null;
  lat: number | null;
  lng: number | null;
  accuracyM: number | null;
  lastLat: number | null;
  lastLng: number | null;
  lastAccuracyM: number | null;
  lastPositionAt: string | null;
  createdAt: string;
  acknowledgedAt: string | null;
  resolvedAt: string | null;
  cancelledAt: string | null;
  resolutionNote: string | null;
  hero: { id: string; userId: string | null; code: string; name: string; phone: string; avatarUrl: string | null };
  hub: { id: string; name: string; nameAr: string | null } | null;
  order: { id: string; trackingNumber: string } | null;
  ticket: { id: string; code: string; status: string } | null;
  acknowledgedBy: { id: string; name: string } | null;
  resolvedBy: { id: string; name: string } | null;
}

/** GET /incidents/:id */
export interface IncidentDetail extends Omit<IncidentRow, 'hero' | 'hub' | 'order'> {
  hero: IncidentRow['hero'] & {
    vehicleType: string | null;
    vehiclePlate: string | null;
    availability: string | null;
    lastLat: number | null;
    lastLng: number | null;
    lastSeenAt: string | null;
    emergencyContact: { name: string; phone: string; relation?: string } | null;
  };
  hub: { id: string; name: string; nameAr: string | null; phone: string | null; lat: number | null; lng: number | null } | null;
  order: { id: string; trackingNumber: string; status: string; recipientName: string; addressLine: string; lat: number | null; lng: number | null } | null;
  positions: Array<{ lat: number; lng: number; accuracyM: number | null; battery: number | null; recordedAt: string }>;
}

/** GET /incidents/live — the Ops shell banner poll. */
export interface IncidentsLive {
  sos: Array<{ id: string; code: string; status: IncidentStatus; createdAt: string; lastPositionAt: string | null; hero: { name: string; code: string; phone: string } }>;
  open: number;
  acknowledged: number;
}
