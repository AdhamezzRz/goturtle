import { Module } from '@nestjs/common';
import { OrdersModule } from '../orders/orders.module';
import { CashoutsService } from './cashouts.service';
import { HeroAdvancesService } from './hero-advances.service';
import { AdvancesOpsController, CashoutsController, HeroAdvancesController, HeroCashoutsController } from './payouts.controller';

/**
 * Faster hero payouts (v1.2): available balance, cash-out to a saved payout
 * method with an Ops queue and batch export, and salary advances repaid from
 * future earnings. Everything moves through the ledger.
 */
@Module({
  imports: [OrdersModule],
  controllers: [HeroCashoutsController, HeroAdvancesController, CashoutsController, AdvancesOpsController],
  providers: [CashoutsService, HeroAdvancesService],
  exports: [CashoutsService, HeroAdvancesService],
})
export class PayoutsModule {}
