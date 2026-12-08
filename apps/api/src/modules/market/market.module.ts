import { Module } from '@nestjs/common';
import { NetworkModule } from '../network/network.module';
import { MarketController } from './market.controller';
import { MarketService } from './market.service';

/**
 * Market studies (v1.2): order-export upload (dependency-free XLSX reader + CSV),
 * area classification, the build.py metrics, region scoring with a seeded
 * sensitivity run, and the generated launch workflow board.
 */
@Module({
  imports: [NetworkModule],
  controllers: [MarketController],
  providers: [MarketService],
  exports: [MarketService],
})
export class MarketModule {}
