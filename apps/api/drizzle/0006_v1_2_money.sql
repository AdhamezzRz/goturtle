CREATE TABLE `hero_payout_methods` (
	`id` varchar(32) NOT NULL,
	`courierId` varchar(32) NOT NULL,
	`type` varchar(20) NOT NULL,
	`label` varchar(80),
	`details` longtext NOT NULL,
	`isDefault` boolean NOT NULL DEFAULT false,
	`isActive` boolean NOT NULL DEFAULT true,
	`createdAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`updatedAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `hero_payout_methods_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `hero_cashout_batches` (
	`id` varchar(32) NOT NULL,
	`code` varchar(24) NOT NULL,
	`methodType` varchar(20),
	`itemsCount` int NOT NULL DEFAULT 0,
	`totalNetCents` int NOT NULL DEFAULT 0,
	`exportedById` varchar(32),
	`createdAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `hero_cashout_batches_id` PRIMARY KEY(`id`),
	CONSTRAINT `hero_cashout_batches_code_unique` UNIQUE(`code`)
);
--> statement-breakpoint
CREATE TABLE `hero_cashouts` (
	`id` varchar(32) NOT NULL,
	`code` varchar(24) NOT NULL,
	`courierId` varchar(32) NOT NULL,
	`methodId` varchar(32),
	`methodType` varchar(20) NOT NULL,
	`methodDetails` longtext NOT NULL,
	`amountCents` int NOT NULL,
	`feeCents` int NOT NULL DEFAULT 0,
	`netCents` int NOT NULL DEFAULT 0,
	`status` varchar(20) NOT NULL DEFAULT 'REQUESTED',
	`mode` varchar(10) NOT NULL DEFAULT 'BATCH',
	`provider` varchar(30) NOT NULL DEFAULT 'manual',
	`providerReference` varchar(120),
	`paymentReference` varchar(120),
	`batchId` varchar(32),
	`idempotencyKey` varchar(80),
	`requestedDay` date NOT NULL,
	`failureReason` varchar(500),
	`decidedById` varchar(32),
	`approvedAt` datetime(3),
	`paidAt` datetime(3),
	`closedAt` datetime(3),
	`createdAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`updatedAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `hero_cashouts_id` PRIMARY KEY(`id`),
	CONSTRAINT `hero_cashouts_code_unique` UNIQUE(`code`),
	CONSTRAINT `hco_courier_key_uq` UNIQUE(`courierId`,`idempotencyKey`)
);
--> statement-breakpoint
CREATE TABLE `hero_advances` (
	`id` varchar(32) NOT NULL,
	`code` varchar(24) NOT NULL,
	`courierId` varchar(32) NOT NULL,
	`status` varchar(20) NOT NULL DEFAULT 'REQUESTED',
	`amountCents` int NOT NULL,
	`repaidCents` int NOT NULL DEFAULT 0,
	`repaymentPct` int NOT NULL DEFAULT 25,
	`limitCents` int NOT NULL DEFAULT 0,
	`reason` varchar(500),
	`methodId` varchar(32),
	`methodType` varchar(20),
	`methodDetails` longtext,
	`paymentReference` varchar(120),
	`decisionNote` varchar(500),
	`decidedById` varchar(32),
	`decidedAt` datetime(3),
	`paidAt` datetime(3),
	`repaidAt` datetime(3),
	`createdAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`updatedAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `hero_advances_id` PRIMARY KEY(`id`),
	CONSTRAINT `hero_advances_code_unique` UNIQUE(`code`)
);
--> statement-breakpoint
CREATE TABLE `hero_advance_repayments` (
	`id` varchar(32) NOT NULL,
	`advanceId` varchar(32) NOT NULL,
	`courierId` varchar(32) NOT NULL,
	`amountCents` int NOT NULL,
	`source` varchar(20) NOT NULL,
	`orderId` varchar(32),
	`reference` varchar(120) NOT NULL,
	`note` varchar(300),
	`createdById` varchar(32),
	`createdAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `hero_advance_repayments_id` PRIMARY KEY(`id`),
	CONSTRAINT `hero_advance_repayments_reference_unique` UNIQUE(`reference`)
);
--> statement-breakpoint
CREATE TABLE `surcharge_rules` (
	`id` varchar(32) NOT NULL,
	`code` varchar(30) NOT NULL,
	`nameEn` varchar(120) NOT NULL,
	`nameAr` varchar(120) NOT NULL,
	`description` varchar(500),
	`isActive` boolean NOT NULL DEFAULT true,
	`priority` int NOT NULL DEFAULT 0,
	`effect` varchar(10) NOT NULL DEFAULT 'FLAT',
	`amountCents` int NOT NULL DEFAULT 0,
	`bp` int NOT NULL DEFAULT 0,
	`exclusive` boolean NOT NULL DEFAULT false,
	`dateFrom` date,
	`dateTo` date,
	`weekdays` longtext,
	`hourFrom` int,
	`hourTo` int,
	`zoneIds` longtext,
	`serviceLevels` longtext,
	`brandIds` longtext,
	`minLoad` int,
	`heroShareBp` int,
	`createdById` varchar(32),
	`createdAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`updatedAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `surcharge_rules_id` PRIMARY KEY(`id`),
	CONSTRAINT `surcharge_rules_code_unique` UNIQUE(`code`)
);
--> statement-breakpoint
CREATE TABLE `delivery_slots` (
	`id` varchar(32) NOT NULL,
	`zoneId` varchar(32) NOT NULL,
	`startMinute` int NOT NULL,
	`endMinute` int NOT NULL,
	`capacity` int NOT NULL DEFAULT 20,
	`priceCents` int NOT NULL DEFAULT 0,
	`weekdays` longtext,
	`isActive` boolean NOT NULL DEFAULT true,
	`createdAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`updatedAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `delivery_slots_id` PRIMARY KEY(`id`),
	CONSTRAINT `dslot_zone_window_uq` UNIQUE(`zoneId`,`startMinute`,`endMinute`)
);
--> statement-breakpoint
CREATE TABLE `delivery_slot_days` (
	`id` varchar(32) NOT NULL,
	`slotId` varchar(32) NOT NULL,
	`day` date NOT NULL,
	`capacity` int,
	`booked` int NOT NULL DEFAULT 0,
	`isClosed` boolean NOT NULL DEFAULT false,
	`createdAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`updatedAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `delivery_slot_days_id` PRIMARY KEY(`id`),
	CONSTRAINT `dslotday_uq` UNIQUE(`slotId`,`day`)
);
--> statement-breakpoint
CREATE TABLE `order_slots` (
	`id` varchar(32) NOT NULL,
	`orderId` varchar(32) NOT NULL,
	`slotId` varchar(32) NOT NULL,
	`zoneId` varchar(32) NOT NULL,
	`day` date NOT NULL,
	`startAt` datetime(3) NOT NULL,
	`endAt` datetime(3) NOT NULL,
	`startMinute` int NOT NULL,
	`endMinute` int NOT NULL,
	`feeCents` int NOT NULL DEFAULT 0,
	`source` varchar(12) NOT NULL DEFAULT 'BRAND',
	`changes` int NOT NULL DEFAULT 0,
	`deliveredAt` datetime(3),
	`adherence` varchar(10),
	`createdAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`updatedAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `order_slots_id` PRIMARY KEY(`id`),
	CONSTRAINT `order_slots_orderId_unique` UNIQUE(`orderId`)
);
--> statement-breakpoint
CREATE TABLE `brand_tax_profiles` (
	`brandId` varchar(32) NOT NULL,
	`receiverType` varchar(1) NOT NULL DEFAULT 'B',
	`taxRegistrationNumber` varchar(20),
	`nationalId` varchar(20),
	`legalName` varchar(200),
	`governate` varchar(100),
	`regionCity` varchar(100),
	`street` varchar(200),
	`buildingNumber` varchar(50),
	`postalCode` varchar(20),
	`email` varchar(191),
	`updatedById` varchar(32),
	`createdAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`updatedAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `brand_tax_profiles_brandId` PRIMARY KEY(`brandId`)
);
--> statement-breakpoint
CREATE TABLE `eta_documents` (
	`id` varchar(32) NOT NULL,
	`internalId` varchar(50) NOT NULL,
	`documentType` varchar(1) NOT NULL DEFAULT 'I',
	`status` varchar(12) NOT NULL DEFAULT 'DRAFT',
	`brandId` varchar(32) NOT NULL,
	`settlementId` varchar(32),
	`parentDocumentId` varchar(32),
	`reason` varchar(500),
	`issuedAt` datetime(3) NOT NULL,
	`netCents` int NOT NULL DEFAULT 0,
	`vatCents` int NOT NULL DEFAULT 0,
	`totalCents` int NOT NULL DEFAULT 0,
	`document` longtext NOT NULL,
	`hashHex` varchar(64),
	`signedBy` varchar(20),
	`adapter` varchar(12),
	`submissionId` varchar(100),
	`etaUuid` varchar(100),
	`longId` varchar(200),
	`etaStatus` varchar(30),
	`validationErrors` longtext,
	`attempts` int NOT NULL DEFAULT 0,
	`nextAttemptAt` datetime(3),
	`lastError` varchar(1000),
	`submittedAt` datetime(3),
	`validatedAt` datetime(3),
	`cancelledAt` datetime(3),
	`cancelReason` varchar(500),
	`createdById` varchar(32),
	`createdAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`updatedAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `eta_documents_id` PRIMARY KEY(`id`),
	CONSTRAINT `eta_documents_internalId_unique` UNIQUE(`internalId`)
);
--> statement-breakpoint
CREATE TABLE `payment_transactions` (
	`id` varchar(32) NOT NULL,
	`provider` varchar(20) NOT NULL DEFAULT 'paymob',
	`providerTxId` varchar(80) NOT NULL,
	`kind` varchar(10) NOT NULL DEFAULT 'PAYMENT',
	`mode` varchar(6) NOT NULL DEFAULT 'test',
	`orderId` varchar(32),
	`amountCents` int NOT NULL DEFAULT 0,
	`currency` varchar(3) NOT NULL DEFAULT 'EGP',
	`success` boolean NOT NULL DEFAULT false,
	`pending` boolean NOT NULL DEFAULT false,
	`outcome` varchar(20),
	`parentTxId` varchar(80),
	`ledgerReference` varchar(120),
	`reconStatus` varchar(12) NOT NULL DEFAULT 'PENDING',
	`reconNote` varchar(500),
	`reconAt` datetime(3),
	`resolvedById` varchar(32),
	`raw` longtext,
	`createdById` varchar(32),
	`createdAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`updatedAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `payment_transactions_id` PRIMARY KEY(`id`),
	CONSTRAINT `ptx_provider_tx_uq` UNIQUE(`provider`,`providerTxId`,`kind`)
);
--> statement-breakpoint
ALTER TABLE `hero_payout_methods` ADD CONSTRAINT `hero_payout_methods_courierId_couriers_id_fk` FOREIGN KEY (`courierId`) REFERENCES `couriers`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `hero_cashouts` ADD CONSTRAINT `hero_cashouts_courierId_couriers_id_fk` FOREIGN KEY (`courierId`) REFERENCES `couriers`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `hero_cashouts` ADD CONSTRAINT `hero_cashouts_methodId_hero_payout_methods_id_fk` FOREIGN KEY (`methodId`) REFERENCES `hero_payout_methods`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `hero_cashouts` ADD CONSTRAINT `hero_cashouts_batchId_hero_cashout_batches_id_fk` FOREIGN KEY (`batchId`) REFERENCES `hero_cashout_batches`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `hero_advances` ADD CONSTRAINT `hero_advances_courierId_couriers_id_fk` FOREIGN KEY (`courierId`) REFERENCES `couriers`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `hero_advances` ADD CONSTRAINT `hero_advances_methodId_hero_payout_methods_id_fk` FOREIGN KEY (`methodId`) REFERENCES `hero_payout_methods`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `hero_advance_repayments` ADD CONSTRAINT `hero_advance_repayments_advanceId_hero_advances_id_fk` FOREIGN KEY (`advanceId`) REFERENCES `hero_advances`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `hero_advance_repayments` ADD CONSTRAINT `hero_advance_repayments_courierId_couriers_id_fk` FOREIGN KEY (`courierId`) REFERENCES `couriers`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `delivery_slots` ADD CONSTRAINT `delivery_slots_zoneId_zones_id_fk` FOREIGN KEY (`zoneId`) REFERENCES `zones`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `delivery_slot_days` ADD CONSTRAINT `delivery_slot_days_slotId_delivery_slots_id_fk` FOREIGN KEY (`slotId`) REFERENCES `delivery_slots`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `order_slots` ADD CONSTRAINT `order_slots_orderId_orders_id_fk` FOREIGN KEY (`orderId`) REFERENCES `orders`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `order_slots` ADD CONSTRAINT `order_slots_slotId_delivery_slots_id_fk` FOREIGN KEY (`slotId`) REFERENCES `delivery_slots`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `brand_tax_profiles` ADD CONSTRAINT `brand_tax_profiles_brandId_brands_id_fk` FOREIGN KEY (`brandId`) REFERENCES `brands`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `eta_documents` ADD CONSTRAINT `eta_documents_brandId_brands_id_fk` FOREIGN KEY (`brandId`) REFERENCES `brands`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `eta_documents` ADD CONSTRAINT `eta_documents_settlementId_settlements_id_fk` FOREIGN KEY (`settlementId`) REFERENCES `settlements`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `hpm_courier_idx` ON `hero_payout_methods` (`courierId`);--> statement-breakpoint
CREATE INDEX `hco_courier_status_idx` ON `hero_cashouts` (`courierId`,`status`);--> statement-breakpoint
CREATE INDEX `hco_status_time_idx` ON `hero_cashouts` (`status`,`createdAt`);--> statement-breakpoint
CREATE INDEX `hco_batch_idx` ON `hero_cashouts` (`batchId`);--> statement-breakpoint
CREATE INDEX `hadv_courier_status_idx` ON `hero_advances` (`courierId`,`status`);--> statement-breakpoint
CREATE INDEX `hadv_status_idx` ON `hero_advances` (`status`,`createdAt`);--> statement-breakpoint
CREATE INDEX `hadvr_advance_idx` ON `hero_advance_repayments` (`advanceId`,`createdAt`);--> statement-breakpoint
CREATE INDEX `surcharge_active_idx` ON `surcharge_rules` (`isActive`,`priority`);--> statement-breakpoint
CREATE INDEX `oslot_day_slot_idx` ON `order_slots` (`day`,`slotId`);--> statement-breakpoint
CREATE INDEX `oslot_zone_day_idx` ON `order_slots` (`zoneId`,`day`);--> statement-breakpoint
CREATE INDEX `eta_status_next_idx` ON `eta_documents` (`status`,`nextAttemptAt`);--> statement-breakpoint
CREATE INDEX `eta_brand_time_idx` ON `eta_documents` (`brandId`,`createdAt`);--> statement-breakpoint
CREATE INDEX `eta_settlement_idx` ON `eta_documents` (`settlementId`);--> statement-breakpoint
CREATE INDEX `ptx_order_idx` ON `payment_transactions` (`orderId`);--> statement-breakpoint
CREATE INDEX `ptx_recon_idx` ON `payment_transactions` (`reconStatus`,`createdAt`);
