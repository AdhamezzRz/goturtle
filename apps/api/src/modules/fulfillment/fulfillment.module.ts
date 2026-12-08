import { Module } from '@nestjs/common';
import { OrdersModule } from '../orders/orders.module';
import { PricingModule } from '../pricing/pricing.module';
import { PushModule } from '../push/push.module';
import { CatalogService } from './catalog.service';
import { ChargesService } from './charges.service';
import { FulfillmentOrdersService } from './fulfillment-orders.service';
import { InboundService } from './inbound.service';
import { StockService } from './stock.service';
import { ChargesController, FulfillmentOrdersController, InboundController, StockController, WarehousesController } from './fulfillment.controller';

/**
 * Warehousing & fulfilment (v1.2): brands store products in GoTurtle
 * warehouses (one per hub), announce inbound shipments, and ship from stock.
 *  - stock.service: the movement ledger (on-hand = sum of movements, never negative),
 *  - inbound.service: receiving, put-away, inventory, cycle counts,
 *  - fulfillment-orders.service: reserve → pick → pack → hand off to the delivery flow → returns,
 *  - charges.service: storage / pick & pack / inbound fees through the ledger.
 */
@Module({
  imports: [OrdersModule, PricingModule, PushModule],
  controllers: [WarehousesController, StockController, InboundController, FulfillmentOrdersController, ChargesController],
  providers: [StockService, CatalogService, ChargesService, InboundService, FulfillmentOrdersService],
  exports: [StockService, CatalogService, ChargesService, InboundService, FulfillmentOrdersService],
})
export class FulfillmentModule {}
