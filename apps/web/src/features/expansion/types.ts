import type { OrderStatus } from '@goturtle/shared';

export interface Ref { id: string; code: string; name: string; nameAr?: string | null }
export interface StockSummary { available: number; reserved: number; receiving: number; packing: number; damaged: number; onHand: number }

export interface Warehouse {
  id: string; code: string; name: string; nameAr: string | null; hubId: string; isActive: boolean;
  hub: { id: string; code: string; name: string; nameAr: string | null; address: string };
  binsCount: number; unitsOnHand: number;
}

export interface Product {
  id: string; brandId: string; sku: string; name: string; barcode: string | null; weightGrams: number; photoUrl: string | null;
  unitValueCents: number; lowStockThreshold: number; isActive: boolean; createdAt: string;
  brand: Ref | null; stock: StockSummary; lowStock: boolean;
}

export type InboundStatus = 'ANNOUNCED' | 'RECEIVING' | 'RECEIVED' | 'CANCELLED';
export interface Inbound {
  id: string; code: string; brandId: string; warehouseId: string; status: InboundStatus; expectedDate: string | null; reference: string | null; notes: string | null;
  expectedUnits: number; receivedUnits: number; damagedUnits: number; receivedAt: string | null; createdAt: string;
  brand: Ref | null; warehouse: Ref | null;
  items?: Array<{ id: string; productId: string; expectedQty: number; receivedQty: number; damagedQty: number; sku: string; name: string; barcode: string | null }>;
}

export type FoStatus = 'RESERVED' | 'PICKING' | 'PICKED' | 'HANDED_OFF' | 'RETURNED' | 'CANCELLED';
export interface FulfilmentOrder {
  id: string; code: string; brandId: string; warehouseId: string; status: FoStatus; brandReference: string | null; recipientName: string; recipientPhone: string;
  delivery: { address: { line: string }; codAmountCents: number; paymentMethod: string };
  unitsCount: number; weightGrams: number; trackingNumber: string | null; notes: string | null; createdAt: string; handedOffAt: string | null;
  brand: Ref | null; warehouse: Ref | null; order: { id: string; trackingNumber: string; status: OrderStatus } | null;
  items?: Array<{ id: string; productId: string; qty: number; pickedQty: number; restockedQty: number; damagedQty: number; sku: string; name: string; barcode: string | null }>;
  pickList?: Array<{ id: string; productId: string; qty: number; pickedQty: number; bin: string; sku: string; name: string; barcode: string | null }>;
}

export interface Movement {
  id: string; productId: string; type: string; qty: number; onHandDelta: number; reservedDelta: number; refType: string | null; refId: string | null;
  reason: string | null; note: string | null; actorName: string | null; createdAt: string; sku: string; name: string; locationCode: string; kind: string;
}

export interface Charge { id: string; type: 'INBOUND' | 'PICK_PACK' | 'STORAGE'; day: string; units: number; feeCents: number; vatCents: number; totalCents: number; description: string; createdAt: string; brand?: Ref | null }

export interface Location { id: string; code: string; kind: 'STORAGE' | 'RECEIVING' | 'PACKING' | 'DAMAGED'; zone: string | null; pickSeq: number; isActive: boolean; units: number; skus: number }

export interface StockRow { id: string; productId: string; brandId: string; locationId: string; onHand: number; reserved: number; sku: string; name: string; barcode: string | null; locationCode: string; kind: Location['kind']; warehouseCode: string; brand: Ref | null }

export interface PutAwayRow { productId: string; warehouseId: string; qty: number; sku: string; name: string; barcode: string | null; brandId: string; warehouseCode: string; suggestedBin: string | null }

export interface ExpansionSettings {
  storagePerUnitDayCents: number; pickPackPerOrderCents: number; pickPackPerItemCents: number; inboundPerUnitCents: number;
  enforceIntercityTransfer: boolean; lowStockPush: boolean;
}

// ------------------------------------------------------------------ line-haul
export interface MetroRef { id: string; code: string; nameEn: string; nameAr: string }
export interface HubRef { id: string; code: string; name: string; nameAr: string | null; metro?: MetroRef | null }
export interface Metro extends MetroRef { isActive: boolean; gatewayHub: HubRef | null; cities: Array<{ id: string; code: string; nameEn: string; nameAr: string }>; hubs: HubRef[] }
export interface Lane { id: string; origin: MetroRef | null; dest: MetroRef | null; tier: string; promiseHours: number; cutoffHour: number; isActive: boolean }

export type ManifestStatus = 'OPEN' | 'IN_TRANSIT' | 'RECEIVING' | 'COMPLETED' | 'CANCELLED';
export interface ManifestItem {
  id: string; bagId: string | null; status: string; note: string | null; receivedAt: string | null; orderId: string; trackingNumber: string; orderStatus: OrderStatus;
  recipientName: string; codAmountCents: number; zoneCode: string; zoneNameEn: string; zoneNameAr: string; brand: Ref | null;
}
export interface Bag { id: string; code: string; status: string; sealNumber: string | null; ordersCount: number; items: ManifestItem[] }
export interface Manifest {
  id: string; code: string; originHubId: string; destHubId: string; status: ManifestStatus; vehicleType: string | null; vehiclePlate: string | null; driverName: string | null; driverPhone: string | null;
  notes: string | null; bagsCount: number; ordersCount: number; receivedCount: number; missingCount: number; extraCount: number; damagedCount: number;
  dispatchedAt: string | null; arrivedAt: string | null; completedAt: string | null; createdAt: string;
  origin: HubRef | null; dest: HubRef | null; intercity: boolean;
  bags?: Bag[]; extras?: ManifestItem[]; pending?: number;
}
export interface CandidateGroup {
  hub: HubRef; intercity: boolean; metro: { code: string; nameEn: string; nameAr: string } | null; count: number;
  orders: Array<{ id: string; trackingNumber: string; recipientName: string; codAmountCents: number; promisedBy: string | null; zoneCode: string; zoneNameEn: string; zoneNameAr: string }>;
}
