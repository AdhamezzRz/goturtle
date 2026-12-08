import { Module } from '@nestjs/common';
import { NetworkModule } from '../network/network.module';
import { OrdersModule } from '../orders/orders.module';
import { PricingModule } from '../pricing/pricing.module';
import { TimeSlotsController, TrackSlotsController } from './time-slots.controller';
import { TimeSlotsService } from './time-slots.service';

/** Delivery time slots (v1.2): windows per zone with capacity and price, booking by brand / recipient, dispatch board, adherence. */
@Module({
  imports: [PricingModule, NetworkModule, OrdersModule],
  controllers: [TimeSlotsController, TrackSlotsController],
  providers: [TimeSlotsService],
  exports: [TimeSlotsService],
})
export class TimeSlotsModule {}
