import { Module } from '@nestjs/common';
import { NetworkModule } from '../network/network.module';
import { OrdersModule } from '../orders/orders.module';
import { PricingModule } from '../pricing/pricing.module';
import { IntercityService } from './intercity.service';
import { ManifestsService } from './manifests.service';
import { IntercityController, ManifestsController } from './linehaul.controller';

/**
 * Hub-to-hub line-haul and intercity (v1.2): metros and lanes (pricing tier + promise for orders
 * between cities), transfer manifests with bags, and the routing rule that keeps intercity parcels
 * out of last-mile dispatch until they reached the destination metro.
 */
@Module({
  imports: [NetworkModule, OrdersModule, PricingModule],
  controllers: [IntercityController, ManifestsController],
  providers: [IntercityService, ManifestsService],
  exports: [IntercityService, ManifestsService],
})
export class LinehaulModule {}
