import { Module } from '@nestjs/common';
import { PayoutsModule } from './payouts.module';

/** v1.2 money & pricing: one entry point for app.module (payouts, surcharges, time slots, e-invoicing). */
@Module({
  imports: [PayoutsModule],
})
export class Money2Module {}
