import { Module } from '@nestjs/common';
import { OrdersModule } from '../orders/orders.module';
import { PricingModule } from '../pricing/pricing.module';
import { TrackingModule } from '../tracking/tracking.module';
import { TicketsModule } from '../tickets/tickets.module';
import { MessagingService } from './messaging.service';
import { PreferencesService } from './preferences.service';
import { ReturnsService } from './returns.service';
import { BotService } from './bot.service';
import { InsightsService } from './insights.service';
import {
  BotController, CustomerSelfServiceController, DeliveryPreferencesController, InsightsController, MessagingController, ReturnsController, WhatsAppWebhookController,
} from './customer-experience.controller';

/**
 * Customer experience (v1.2):
 *  - message delivery: receipts, SMS fallback, opt-out, delivery-rate view,
 *  - delivery preferences on the tracking page (shown to the hero and Ops),
 *  - self-service returns / exchanges approved by the brand,
 *  - the WhatsApp assistant and its Ops simulator,
 *  - brand insights.
 */
@Module({
  imports: [OrdersModule, PricingModule, TrackingModule, TicketsModule],
  controllers: [
    CustomerSelfServiceController, DeliveryPreferencesController, ReturnsController, MessagingController, WhatsAppWebhookController, BotController, InsightsController,
  ],
  providers: [MessagingService, PreferencesService, ReturnsService, BotService, InsightsService],
  exports: [MessagingService, PreferencesService, ReturnsService, BotService, InsightsService],
})
export class CustomerExperienceModule {}
