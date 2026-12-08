import { Module } from '@nestjs/common';
import { NetworkModule } from '../network/network.module';
import { OrdersModule } from '../orders/orders.module';
import { PricingModule } from '../pricing/pricing.module';
import { SurchargesController } from './surcharges.controller';
import { SurchargesService } from './surcharges.service';

/** Peak-day surcharges (v1.2): rule engine on top of the pricing quote, rules CRUD and a simulator. */
@Module({
  imports: [PricingModule, NetworkModule, OrdersModule],
  controllers: [SurchargesController],
  providers: [SurchargesService],
  exports: [SurchargesService],
})
export class SurchargesModule {}
