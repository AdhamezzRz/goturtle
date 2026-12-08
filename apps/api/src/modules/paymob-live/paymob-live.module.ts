import { Module } from '@nestjs/common';
import { PaymentsModule } from '../payments/payments.module';
import { PaymobLiveController } from './paymob-live.controller';
import { PaymobLiveService } from './paymob-live.service';

/** Paymob live readiness (v1.2): gateway transaction log, test/live guard, refunds / voids, reconciliation. */
@Module({
  imports: [PaymentsModule],
  controllers: [PaymobLiveController],
  providers: [PaymobLiveService],
  exports: [PaymobLiveService],
})
export class PaymobLiveModule {}
