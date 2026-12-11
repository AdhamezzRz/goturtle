import { Injectable, Logger } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { DomainEvents, type OrderStatusChangedEvent } from '../../core/events';
import { StoreSyncService } from './store-sync.service';

/** Pushes shipment progress back to the store the order came from (tracking number + link, store-side status). */
@Injectable()
export class IntegrationsListener {
  private readonly log = new Logger('IntegrationsListener');

  constructor(private readonly sync: StoreSyncService) {}

  @OnEvent(DomainEvents.OrderStatusChanged, { async: true })
  async onStatusChanged(e: OrderStatusChangedEvent) {
    try {
      await this.sync.onStatusChanged(e);
    } catch (err) {
      // Never let a store problem reach the order workflow.
      this.log.error(`store sync for ${e.trackingNumber} (${e.to}) failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
}
