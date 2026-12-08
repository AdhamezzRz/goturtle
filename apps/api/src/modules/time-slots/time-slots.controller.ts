import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Put, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { DomainError } from '../../common/errors';
import { Access, CurrentPrincipal, RequestMeta, type RequestMetaInfo } from '../../common/decorators';
import type { Principal } from '../../common/principal';
import { requireAnyPermission } from '../orders/ops-kit';
import { AvailabilityQuery, BoardQuery, BookSlotDto, ListSlotsQuery, SlotDayDto, SlotDto, SlotReportQuery, UpdateSlotDto } from './time-slots.dto';
import { TimeSlotsService } from './time-slots.service';

const CanManage = () => Access({ actors: ['staff'], permissions: ['network.manage'] });

function assertDay(day: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new DomainError('INVALID_DATE', 'day must be YYYY-MM-DD', 400);
  return day;
}

@ApiTags('Delivery time slots')
@ApiBearerAuth()
@Controller({ path: 'time-slots', version: '1' })
export class TimeSlotsController {
  constructor(private readonly slots: TimeSlotsService) {}

  @Access({ actors: ['staff'] })
  @Get()
  @ApiOperation({ summary: 'Delivery windows per zone (capacity, price, weekdays)' })
  list(@Query() q: ListSlotsQuery, @CurrentPrincipal() p: Principal) {
    requireAnyPermission(p, ['network.read', 'network.manage', 'dispatch.manage']);
    return this.slots.list(q.zoneId);
  }

  @CanManage()
  @Post()
  create(@Body() dto: SlotDto, @CurrentPrincipal() p: Principal, @RequestMeta() meta: RequestMetaInfo) {
    return this.slots.create(dto, p, meta);
  }

  @Access({ actors: ['staff', 'brand'], permissions: ['orders.read'] })
  @Get('availability')
  @ApiOperation({ summary: 'Windows of a zone (or of an order) for the next days with what is left of each' })
  availability(@Query() q: AvailabilityQuery, @CurrentPrincipal() p: Principal) {
    return this.slots.availabilityFor(q, p);
  }

  @Access({ actors: ['staff'] })
  @Get('board')
  @ApiOperation({ summary: "Dispatch: a day's booked orders grouped by window, earliest first" })
  board(@Query() q: BoardQuery, @CurrentPrincipal() p: Principal) {
    requireAnyPermission(p, ['dispatch.manage', 'runsheets.read', 'orders.read']);
    return this.slots.board(q);
  }

  @Access({ actors: ['staff'] })
  @Get('report')
  @ApiOperation({ summary: 'Slot adherence: delivered on time / early / late per window' })
  report(@Query() q: SlotReportQuery, @CurrentPrincipal() p: Principal) {
    requireAnyPermission(p, ['analytics.read', 'dispatch.manage']);
    return this.slots.report(q);
  }

  @Access({ actors: ['staff', 'brand'], permissions: ['orders.read'] })
  @Get('orders/:orderId')
  booking(@Param('orderId') orderId: string, @CurrentPrincipal() p: Principal) {
    return this.slots.bookingFor(orderId, p);
  }

  @Access({ actors: ['staff', 'brand'], permissions: ['orders.update'] })
  @Put('orders/:orderId')
  @ApiOperation({ summary: 'Book or change the delivery window of an order (re-prices it when the window has a price)' })
  book(@Param('orderId') orderId: string, @Body() dto: BookSlotDto, @CurrentPrincipal() p: Principal, @RequestMeta() meta: RequestMetaInfo) {
    return this.slots.bookFor(orderId, dto.slotId, dto.day, p, meta);
  }

  @Access({ actors: ['staff', 'brand'], permissions: ['orders.update'] })
  @Delete('orders/:orderId')
  unbook(@Param('orderId') orderId: string, @CurrentPrincipal() p: Principal, @RequestMeta() meta: RequestMetaInfo) {
    return this.slots.unbook(orderId, p, meta);
  }

  @CanManage()
  @Patch(':id')
  update(@Param('id') id: string, @Body() dto: UpdateSlotDto, @CurrentPrincipal() p: Principal, @RequestMeta() meta: RequestMetaInfo) {
    return this.slots.update(id, dto, p, meta);
  }

  @CanManage()
  @Delete(':id')
  remove(@Param('id') id: string, @CurrentPrincipal() p: Principal, @RequestMeta() meta: RequestMetaInfo) {
    return this.slots.remove(id, p, meta);
  }

  @CanManage()
  @Put(':id/days/:day')
  @ApiOperation({ summary: 'Capacity override or closure for one day' })
  setDay(@Param('id') id: string, @Param('day') day: string, @Body() dto: SlotDayDto, @CurrentPrincipal() p: Principal, @RequestMeta() meta: RequestMetaInfo) {
    return this.slots.setDay(id, assertDay(day), dto, p, meta);
  }
}

const CUSTOMER_LIMIT = { default: { limit: 10, ttl: 60_000 } };

@ApiTags('Tracking')
@ApiBearerAuth()
@Access({ actors: ['customer'] })
@Controller({ path: 'track', version: '1' })
export class TrackSlotsController {
  constructor(private readonly slots: TimeSlotsService) {}

  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @Get(':trackingNumber/slots')
  @ApiOperation({ summary: 'Recipient: the booked delivery window and the windows they may choose' })
  options(@Param('trackingNumber') tn: string, @CurrentPrincipal() p: Principal) {
    return this.slots.customerOptions(tn, p);
  }

  @Throttle(CUSTOMER_LIMIT)
  @Post(':trackingNumber/slot')
  @HttpCode(200)
  @ApiOperation({ summary: 'Recipient: pick or change the delivery window' })
  book(@Param('trackingNumber') tn: string, @Body() dto: BookSlotDto, @CurrentPrincipal() p: Principal) {
    return this.slots.customerBook(tn, dto.slotId, dto.day, p);
  }
}
