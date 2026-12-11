import { Module } from '@nestjs/common';
import { NetworkModule } from '../network/network.module';
import { OrdersModule } from '../orders/orders.module';
import { PricingModule } from '../pricing/pricing.module';
import { TrackingModule } from '../tracking/tracking.module';
import { DevelopersController } from './developers.controller';
import { LabelsController } from './labels.controller';
import { PluginConnectionsService } from './plugin-connections.service';
import { PluginPackageService } from './plugin-package.service';
import { PluginsController } from './plugins.controller';
import { PublishableKeysController } from './publishable-keys.controller';
import { PublishableKeysService } from './publishable-keys.service';
import { WidgetsController } from './widgets.controller';

/**
 * Everything a merchant installs or copies onto their own site, and the public
 * API surface behind it:
 *  - publishable keys + the widget endpoints (areas, fee quote, tracking),
 *  - the WooCommerce plugin: packaging/download and the plugin ↔ GoTurtle connection,
 *  - printable labels for integrations,
 *  - the developer reference (webhook payloads, error codes, Postman collection).
 */
@Module({
  imports: [NetworkModule, PricingModule, OrdersModule, TrackingModule],
  controllers: [PublishableKeysController, WidgetsController, PluginsController, LabelsController, DevelopersController],
  providers: [PublishableKeysService, PluginPackageService, PluginConnectionsService],
  exports: [PublishableKeysService, PluginPackageService],
})
export class StorefrontModule {}
