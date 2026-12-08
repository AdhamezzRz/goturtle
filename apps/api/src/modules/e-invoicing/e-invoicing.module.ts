import { Module } from '@nestjs/common';
import { BrandEInvoicesController, EInvoicesController } from './e-invoicing.controller';
import { EInvoicingService } from './e-invoicing.service';

/** ETA e-invoicing (v1.2): tax invoices and credit notes for brand settlements, signer and submission adapters. */
@Module({
  controllers: [EInvoicesController, BrandEInvoicesController],
  providers: [EInvoicingService],
  exports: [EInvoicingService],
})
export class EInvoicingModule {}
