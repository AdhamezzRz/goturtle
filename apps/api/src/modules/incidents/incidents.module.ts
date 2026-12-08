import { Module } from '@nestjs/common';
import { CouriersModule } from '../couriers/couriers.module';
import { PushModule } from '../push/push.module';
import { TicketsModule } from '../tickets/tickets.module';
import { HeroIncidentsController, IncidentsController } from './incidents.controller';
import { IncidentsService } from './incidents.service';

/** Hero safety: SOS and "report a problem" (`/hero/incidents`), and the Ops incident desk (`/incidents`). */
@Module({
  imports: [CouriersModule, PushModule, TicketsModule],
  controllers: [HeroIncidentsController, IncidentsController],
  providers: [IncidentsService],
  exports: [IncidentsService],
})
export class IncidentsModule {}
