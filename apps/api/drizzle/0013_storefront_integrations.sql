CREATE TABLE `publishable_keys` (
	`id` varchar(32) NOT NULL,
	`brandId` varchar(32) NOT NULL,
	`name` varchar(120) NOT NULL,
	`publicKey` varchar(64) NOT NULL,
	`allowedOrigins` longtext NOT NULL,
	`rateLimitPerMinute` int NOT NULL DEFAULT 60,
	`lastUsedAt` datetime(3),
	`lastOrigin` varchar(191),
	`revokedAt` datetime(3),
	`createdById` varchar(32),
	`createdAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `publishable_keys_id` PRIMARY KEY(`id`),
	CONSTRAINT `publishable_keys_publicKey_unique` UNIQUE(`publicKey`)
);
--> statement-breakpoint
CREATE TABLE `idempotency_keys` (
	`id` varchar(32) NOT NULL,
	`brandId` varchar(32) NOT NULL,
	`idemKey` varchar(120) NOT NULL,
	`requestHash` varchar(64) NOT NULL,
	`orderId` varchar(32),
	`createdAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `idempotency_keys_id` PRIMARY KEY(`id`),
	CONSTRAINT `idem_brand_key_uq` UNIQUE(`brandId`,`idemKey`)
);
--> statement-breakpoint
CREATE TABLE `plugin_connections` (
	`id` varchar(32) NOT NULL,
	`brandId` varchar(32) NOT NULL,
	`apiKeyId` varchar(32),
	`platform` varchar(40) NOT NULL,
	`siteUrl` varchar(191) NOT NULL,
	`pluginVersion` varchar(20),
	`platformVersion` varchar(40),
	`cmsVersion` varchar(40),
	`phpVersion` varchar(20),
	`locale` varchar(20),
	`webhookEndpointId` varchar(32),
	`webhookError` varchar(300),
	`status` varchar(20) NOT NULL DEFAULT 'CONNECTED',
	`lastSeenAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`createdAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`updatedAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `plugin_connections_id` PRIMARY KEY(`id`),
	CONSTRAINT `plugconn_site_uq` UNIQUE(`brandId`,`platform`,`siteUrl`)
);
--> statement-breakpoint
ALTER TABLE `publishable_keys` ADD CONSTRAINT `publishable_keys_brandId_brands_id_fk` FOREIGN KEY (`brandId`) REFERENCES `brands`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `idempotency_keys` ADD CONSTRAINT `idempotency_keys_brandId_brands_id_fk` FOREIGN KEY (`brandId`) REFERENCES `brands`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `plugin_connections` ADD CONSTRAINT `plugin_connections_brandId_brands_id_fk` FOREIGN KEY (`brandId`) REFERENCES `brands`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `plugin_connections` ADD CONSTRAINT `plugin_connections_webhookEndpointId_webhook_endpoints_id_fk` FOREIGN KEY (`webhookEndpointId`) REFERENCES `webhook_endpoints`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `pubkey_brand_idx` ON `publishable_keys` (`brandId`);--> statement-breakpoint
CREATE INDEX `idem_created_idx` ON `idempotency_keys` (`createdAt`);
