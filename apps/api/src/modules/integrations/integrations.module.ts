import { Module } from '@nestjs/common';
import { IntegrationsController, IntegrationsInboundController } from './integrations.controller';
import { IntegrationsService } from './integrations.service';
import { IntegrationsListener } from './integrations.listener';
import { CustomIntegrationsController, CustomIntegrationsInboundController } from './custom/custom.controller';
import { CustomIntegrationsService } from './custom/custom.service';

@Module({
  // Order matters. The universal connector's routes (/integrations/custom/…) come first so that
  // `:provider/:connectionId/orders` and `/integrations/:id` never capture them; then inbound
  // before management: /integrations/shopify/… must not be captured by /integrations/:id.
  controllers: [CustomIntegrationsInboundController, CustomIntegrationsController, IntegrationsInboundController, IntegrationsController],
  providers: [IntegrationsService, IntegrationsListener, CustomIntegrationsService],
  exports: [IntegrationsService],
})
export class IntegrationsModule {}
