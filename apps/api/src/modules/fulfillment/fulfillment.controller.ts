import { Body, Controller, Get, HttpCode, Param, Patch, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { IsOptional, IsString, MaxLength } from 'class-validator';
import { Access, CurrentPrincipal, RequestMeta, type RequestMetaInfo } from '../../common/decorators';
import { isStaff, type Principal } from '../../common/principal';
import { cairoToday } from '../../db/helpers';
import { addDays } from '../orders/ops-kit';
import { CatalogService } from './catalog.service';
import { ChargesService } from './charges.service';
import { FulfillmentOrdersService } from './fulfillment-orders.service';
import { InboundService } from './inbound.service';
import {
  BrandQuery, CancelFulfillmentDto, ChargeListQuery, CreateFulfillmentOrderDto, CreateInboundDto, CreateLocationDto, CreateProductDto, CreateWarehouseDto, DamageStockDto,
  FulfillmentListQuery, GenerateLocationsDto, InboundListQuery, MovementListQuery, PackDto, PickDto, ProductListQuery, PutAwayDto, ReceiveInboundDto, ReturnToStockDto,
  RunStorageDto, StockCountDto, StockListQuery, UpdateLocationDto, UpdateProductDto, UpdateWarehouseDto, WarehouseQuery,
} from './fulfillment.dto';

const READ = { actors: ['staff', 'brand', 'apiKey'], permissions: ['orders.read'] } as const;
const BRAND_WRITE = { actors: ['staff', 'brand', 'apiKey'], permissions: ['orders.create'] } as const;
const FLOOR = { actors: ['staff'], permissions: ['hubs.scan'] } as const;
const SETUP = { actors: ['staff'], permissions: ['network.manage'] } as const;
const rule = <T extends { actors: readonly string[]; permissions: readonly string[] }>(r: T) => ({ actors: [...r.actors], permissions: [...r.permissions] }) as Parameters<typeof Access>[0];

class OverviewQuery extends BrandQuery {
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(32) warehouseId?: string;
}

@ApiTags('Fulfilment — warehouses')
@ApiBearerAuth()
@Controller({ path: 'fulfillment', version: '1' })
export class WarehousesController {
  constructor(private readonly catalog: CatalogService, private readonly orders: FulfillmentOrdersService, private readonly inbound: InboundService) {}

  @Access(rule(READ))
  @Get('overview')
  @ApiOperation({ summary: 'Headline numbers: products, low stock, units by state, fulfilment orders and inbound shipments by status' })
  async overview(@Query() q: OverviewQuery, @CurrentPrincipal() p: Principal) {
    const base = await this.orders.overview(p, q.brandId, q.warehouseId);
    return isStaff(p) ? { ...base, floor: await this.inbound.opsCounters(q.warehouseId) } : base;
  }

  @Access(rule(READ))
  @Get('warehouses')
  @ApiOperation({ summary: 'Warehouses (brands see the active ones)' })
  warehouses(@CurrentPrincipal() p: Principal) {
    return this.catalog.listWarehouses({ activeOnly: !isStaff(p) });
  }

  @Access(rule(SETUP))
  @Post('warehouses')
  @ApiOperation({ summary: 'Open a warehouse inside a hub (one per hub); creates the receiving, packing and damaged locations' })
  createWarehouse(@Body() dto: CreateWarehouseDto, @CurrentPrincipal() p: Principal, @RequestMeta() meta: RequestMetaInfo) {
    return this.catalog.createWarehouse(dto, p, meta);
  }

  @Access(rule(SETUP))
  @Patch('warehouses/:id')
  updateWarehouse(@Param('id') id: string, @Body() dto: UpdateWarehouseDto, @CurrentPrincipal() p: Principal, @RequestMeta() meta: RequestMetaInfo) {
    return this.catalog.updateWarehouse(id, dto, p, meta);
  }

  @Access({ actors: ['staff'], permissions: ['orders.read'] })
  @Get('warehouses/:id/locations')
  @ApiOperation({ summary: 'Storage locations of a warehouse with the units they hold' })
  locations(@Param('id') id: string) {
    return this.catalog.listLocations(id);
  }

  @Access(rule(SETUP))
  @Post('warehouses/:id/locations')
  createLocation(@Param('id') id: string, @Body() dto: CreateLocationDto, @CurrentPrincipal() p: Principal, @RequestMeta() meta: RequestMetaInfo) {
    return this.catalog.createLocation(id, dto, p, meta);
  }

  @Access(rule(SETUP))
  @Post('warehouses/:id/locations/generate')
  @HttpCode(200)
  @ApiOperation({ summary: 'Create a block of bins: zone × aisles × bins per aisle (existing codes are skipped)' })
  generate(@Param('id') id: string, @Body() dto: GenerateLocationsDto, @CurrentPrincipal() p: Principal, @RequestMeta() meta: RequestMetaInfo) {
    return this.catalog.generateLocations(id, dto, p, meta);
  }

  @Access(rule(SETUP))
  @Patch('locations/:id')
  updateLocation(@Param('id') id: string, @Body() dto: UpdateLocationDto, @CurrentPrincipal() p: Principal, @RequestMeta() meta: RequestMetaInfo) {
    return this.catalog.updateLocation(id, dto, p, meta);
  }
}

@ApiTags('Fulfilment — products & stock')
@ApiBearerAuth()
@Controller({ path: 'fulfillment', version: '1' })
export class StockController {
  constructor(private readonly catalog: CatalogService, private readonly inbound: InboundService) {}

  @Access(rule(READ))
  @Get('products')
  @ApiOperation({ summary: 'Products with their stock (available, reserved, receiving, packing, damaged) and the low-stock flag' })
  products(@Query() q: ProductListQuery, @CurrentPrincipal() p: Principal) {
    return this.catalog.listProducts(q, p);
  }

  @Access(rule(BRAND_WRITE))
  @Post('products')
  createProduct(@Body() dto: CreateProductDto, @CurrentPrincipal() p: Principal, @RequestMeta() meta: RequestMetaInfo) {
    return this.catalog.createProduct(dto, p, meta);
  }

  @Access(rule(READ))
  @Get('products/:id')
  product(@Param('id') id: string, @CurrentPrincipal() p: Principal) {
    return this.catalog.productDetail(id, p);
  }

  @Access(rule(BRAND_WRITE))
  @Patch('products/:id')
  updateProduct(@Param('id') id: string, @Body() dto: UpdateProductDto, @CurrentPrincipal() p: Principal, @RequestMeta() meta: RequestMetaInfo) {
    return this.catalog.updateProduct(id, dto, p, meta);
  }

  @Access(rule(READ))
  @Get('stock')
  @ApiOperation({ summary: 'Stock by product and location' })
  stock(@Query() q: StockListQuery, @CurrentPrincipal() p: Principal) {
    return this.inbound.stockList(q, p);
  }

  @Access(rule(READ))
  @Get('stock/movements')
  @ApiOperation({ summary: 'The stock ledger (every movement), newest first' })
  movements(@Query() q: MovementListQuery, @CurrentPrincipal() p: Principal) {
    return this.inbound.movements(q, p);
  }

  @Access(rule(FLOOR))
  @Post('stock/counts')
  @HttpCode(200)
  @ApiOperation({ summary: 'Cycle count / adjustment: counted quantities replace the book quantities, with a reason' })
  count(@Body() dto: StockCountDto, @CurrentPrincipal() p: Principal, @RequestMeta() meta: RequestMetaInfo) {
    return this.inbound.count(dto, p, meta);
  }

  @Access(rule(FLOOR))
  @Post('stock/damage')
  @HttpCode(200)
  @ApiOperation({ summary: 'Move sellable units from a bin to the damaged quarantine' })
  damage(@Body() dto: DamageStockDto, @CurrentPrincipal() p: Principal, @RequestMeta() meta: RequestMetaInfo) {
    return this.inbound.damage(dto, p, meta);
  }

  @Access(rule(FLOOR))
  @Get('putaway')
  @ApiOperation({ summary: 'Units on the receiving dock waiting for a bin, with a suggested bin' })
  putAwayQueue(@Query() q: WarehouseQuery) {
    return this.inbound.putAwayQueue(q.warehouseId);
  }

  @Access(rule(FLOOR))
  @Post('putaway')
  @HttpCode(200)
  putAway(@Body() dto: PutAwayDto, @CurrentPrincipal() p: Principal, @RequestMeta() meta: RequestMetaInfo) {
    return this.inbound.putAway(dto, p, meta);
  }
}

@ApiTags('Fulfilment — inbound shipments')
@ApiBearerAuth()
@Controller({ path: 'fulfillment/inbounds', version: '1' })
export class InboundController {
  constructor(private readonly inbound: InboundService) {}

  @Access(rule(READ))
  @Get()
  list(@Query() q: InboundListQuery, @CurrentPrincipal() p: Principal) {
    return this.inbound.list(q, p);
  }

  @Access(rule(BRAND_WRITE))
  @Post()
  @ApiOperation({ summary: 'Announce a shipment of stock to a warehouse' })
  create(@Body() dto: CreateInboundDto, @CurrentPrincipal() p: Principal, @RequestMeta() meta: RequestMetaInfo) {
    return this.inbound.create(dto, p, meta);
  }

  @Access(rule(READ))
  @Get(':id')
  get(@Param('id') id: string, @CurrentPrincipal() p: Principal) {
    return this.inbound.detail(id, p);
  }

  @Access(rule(BRAND_WRITE))
  @Post(':id/cancel')
  @HttpCode(200)
  cancel(@Param('id') id: string, @CurrentPrincipal() p: Principal, @RequestMeta() meta: RequestMetaInfo) {
    return this.inbound.cancel(id, p, meta);
  }

  @Access(rule(FLOOR))
  @Post(':id/receive')
  @HttpCode(200)
  @ApiOperation({ summary: 'Count units in (sellable and damaged). `complete: true` closes the shipment and charges inbound handling.' })
  receive(@Param('id') id: string, @Body() dto: ReceiveInboundDto, @CurrentPrincipal() p: Principal, @RequestMeta() meta: RequestMetaInfo) {
    return this.inbound.receive(id, dto, p, meta);
  }
}

@ApiTags('Fulfilment — orders')
@ApiBearerAuth()
@Controller({ path: 'fulfillment/orders', version: '1' })
export class FulfillmentOrdersController {
  constructor(private readonly orders: FulfillmentOrdersService) {}

  @Access(rule(READ))
  @Get()
  list(@Query() q: FulfillmentListQuery, @CurrentPrincipal() p: Principal) {
    return this.orders.list(q, p);
  }

  @Access(rule(BRAND_WRITE))
  @Post()
  @ApiOperation({ summary: 'Ship SKUs from the warehouse to a customer: validates the delivery like a normal order and reserves the stock' })
  create(@Body() dto: CreateFulfillmentOrderDto, @CurrentPrincipal() p: Principal, @RequestMeta() meta: RequestMetaInfo) {
    return this.orders.create(dto, p, meta);
  }

  @Access(rule(READ))
  @Get(':id')
  @ApiOperation({ summary: 'Order with its lines and the pick list sorted by bin' })
  get(@Param('id') id: string, @CurrentPrincipal() p: Principal) {
    return this.orders.detail(id, p);
  }

  @Access(rule(FLOOR))
  @Post(':id/pick')
  @HttpCode(200)
  pick(@Param('id') id: string, @Body() dto: PickDto, @CurrentPrincipal() p: Principal, @RequestMeta() meta: RequestMetaInfo) {
    return this.orders.pick(id, dto, p, meta);
  }

  @Access(rule(FLOOR))
  @Post(':id/pack')
  @HttpCode(200)
  @ApiOperation({ summary: 'Pack (scan or confirm) and hand off: creates the delivery order, received at the warehouse hub, and charges pick & pack' })
  pack(@Param('id') id: string, @Body() dto: PackDto, @CurrentPrincipal() p: Principal, @RequestMeta() meta: RequestMetaInfo) {
    return this.orders.pack(id, dto, p, meta);
  }

  @Access({ actors: ['staff', 'brand', 'apiKey'], permissions: ['orders.read'] })
  @Post(':id/cancel')
  @HttpCode(200)
  @ApiOperation({ summary: 'Cancel and release the stock (brands: only before picking starts)' })
  cancel(@Param('id') id: string, @Body() dto: CancelFulfillmentDto, @CurrentPrincipal() p: Principal, @RequestMeta() meta: RequestMetaInfo) {
    return this.orders.cancel(id, dto, p, meta);
  }

  @Access(rule(FLOOR))
  @Post(':id/return')
  @HttpCode(200)
  @ApiOperation({ summary: 'A returned parcel goes back to stock (or to damaged)' })
  returnToStock(@Param('id') id: string, @Body() dto: ReturnToStockDto, @CurrentPrincipal() p: Principal, @RequestMeta() meta: RequestMetaInfo) {
    return this.orders.returnToStock(id, dto, p, meta);
  }
}

@ApiTags('Fulfilment — fees')
@ApiBearerAuth()
@Controller({ path: 'fulfillment/charges', version: '1' })
export class ChargesController {
  constructor(private readonly charges: ChargesService) {}

  @Access({ actors: ['staff', 'brand'], permissions: ['orders.read'] })
  @Get()
  @ApiOperation({ summary: 'Fulfilment fees charged (storage, pick & pack, inbound handling) with totals and the current rates' })
  list(@Query() q: ChargeListQuery, @CurrentPrincipal() p: Principal) {
    return this.charges.list(q, p);
  }

  @Access({ actors: ['staff'], permissions: ['finance.manage'] })
  @Post('run-storage')
  @HttpCode(200)
  @ApiOperation({ summary: 'Charge storage for a closed day now (idempotent; the daily job does this automatically)' })
  runStorage(@Body() dto: RunStorageDto) {
    return this.charges.chargeStorageFor(dto.day ?? addDays(cairoToday(), -1));
  }
}
