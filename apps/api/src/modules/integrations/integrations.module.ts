import { Module } from '@nestjs/common';
import { IntegrationsController, IntegrationsInboundController, IntegrationsToolsController } from './integrations.controller';
import { IntegrationsService } from './integrations.service';
import { IntegrationsListener } from './integrations.listener';
import { IntegrationEventsService } from './integration-events.service';
import { StoreClientsService } from './store-clients.service';
import { StoreWebhooksService } from './store-webhooks.service';
import { StoreSyncService } from './store-sync.service';
import { StoreImportService } from './store-import.service';

@Module({
  // Order matters: inbound receivers, then the fixed paths (/integrations/meta, /integrations/events), then /integrations/:id.
  controllers: [IntegrationsInboundController, IntegrationsToolsController, IntegrationsController],
  providers: [IntegrationsService, IntegrationsListener, IntegrationEventsService, StoreClientsService, StoreWebhooksService, StoreSyncService, StoreImportService],
  exports: [IntegrationsService, IntegrationEventsService],
})
export class IntegrationsModule {}
