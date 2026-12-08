import { Module } from '@nestjs/common';
import { FulfillmentModule } from './fulfillment.module';

/** v1.2 expansion: one entry in AppModule for the lane's modules (fulfilment, line-haul). */
@Module({ imports: [FulfillmentModule], exports: [FulfillmentModule] })
export class ExpansionModule {}
