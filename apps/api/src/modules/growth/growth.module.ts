import { Module } from '@nestjs/common';
import { BrandsModule } from '../brands/brands.module';
import { CouriersModule } from '../couriers/couriers.module';
import { NetworkModule } from '../network/network.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { PricingModule } from '../pricing/pricing.module';
import { SettingsModule } from '../settings/settings.module';
import { ApplicationKitService } from './application-kit.service';
import { BrandApplicationsService } from './brand-applications.service';
import { CalculatorService } from './calculator.service';
import { HeroApplicationsService } from './hero-applications.service';
import { ReferralsService } from './referrals.service';
import { TrainingService } from './training.service';
import {
  BrandApplicantController, BrandApplicationsController, GrowthPublicController, HeroApplicantController, HeroApplicationsController,
  HeroGrowthController, ReferralsController, TrainingAdminController,
} from './growth.controller';

/**
 * Growth (v1.2): brands and heroes apply by themselves and Ops only approves.
 *  - brand self-signup with KYC documents and an approval queue,
 *  - public price calculator backed by the real pricing engine,
 *  - hero recruitment pipeline, training modules and quiz,
 *  - referral codes with bonuses paid through the ledger.
 */
@Module({
  imports: [BrandsModule, CouriersModule, NetworkModule, NotificationsModule, PricingModule, SettingsModule],
  controllers: [
    // Order matters: the public controllers own growth/public/…, and …/hero-applications/board must win over :id.
    GrowthPublicController, BrandApplicantController, HeroApplicantController,
    BrandApplicationsController, HeroApplicationsController, TrainingAdminController, ReferralsController, HeroGrowthController,
  ],
  providers: [ApplicationKitService, BrandApplicationsService, CalculatorService, HeroApplicationsService, ReferralsService, TrainingService],
  exports: [BrandApplicationsService, HeroApplicationsService, ReferralsService, TrainingService, CalculatorService],
})
export class GrowthModule {}
