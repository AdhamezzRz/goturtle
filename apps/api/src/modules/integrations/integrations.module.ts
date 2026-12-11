import { Module } from '@nestjs/common';
import { IntegrationsController, IntegrationsInboundController, IntegrationsToolsController } from './integrations.controller';
import { IntegrationsService } from './integrations.service';
import { IntegrationsListener } from './integrations.listener';
import { IntegrationEventsService } from './integration-events.service';
import { StoreClientsService } from './store-clients.service';
import { StoreWebhooksService } from './store-webhooks.service';
import { StoreSyncService } from './store-sync.service';
import { StoreImportService } from './store-import.service';
import { CustomIntegrationsController, CustomIntegrationsInboundController } from './custom/custom.controller';
import { CustomIntegrationsService } from './custom/custom.service';

@Module({
  // Order matters: the universal connector's /integrations/custom/… routes first (so
  // `:provider/:connectionId/orders` and `/integrations/:id` never capture them), then the
  // store inbound receivers, then the fixed paths (/integrations/meta, /events), then /integrations/:id.
  controllers: [CustomIntegrationsInboundController, CustomIntegrationsController, IntegrationsInboundController, IntegrationsToolsController, IntegrationsController],
  providers: [IntegrationsService, IntegrationsListener, IntegrationEventsService, StoreClientsService, StoreWebhooksService, StoreSyncService, StoreImportService, CustomIntegrationsService],
  exports: [IntegrationsService, IntegrationEventsService],
})
export class IntegrationsModule {}
