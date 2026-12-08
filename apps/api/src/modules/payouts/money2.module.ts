import { Module } from '@nestjs/common';
import { EInvoicingModule } from '../e-invoicing/e-invoicing.module';
import { PaymobLiveModule } from '../paymob-live/paymob-live.module';
import { SurchargesModule } from '../surcharges/surcharges.module';
import { TimeSlotsModule } from '../time-slots/time-slots.module';
import { PayoutsModule } from './payouts.module';

/** v1.2 money & pricing: one entry point for app.module (payouts, surcharges, time slots, e-invoicing). */
@Module({
  imports: [PayoutsModule, SurchargesModule, TimeSlotsModule, EInvoicingModule, PaymobLiveModule],
})
export class Money2Module {}
