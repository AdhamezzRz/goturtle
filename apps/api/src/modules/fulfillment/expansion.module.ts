import { Module } from '@nestjs/common';
import { FulfillmentModule } from './fulfillment.module';
import { LinehaulModule } from '../linehaul/linehaul.module';

/** v1.2 expansion: one entry in AppModule for the lane's modules (fulfilment, line-haul). */
@Module({ imports: [FulfillmentModule, LinehaulModule], exports: [FulfillmentModule, LinehaulModule] })
export class ExpansionModule {}
