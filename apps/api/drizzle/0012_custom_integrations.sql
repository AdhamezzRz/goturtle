CREATE TABLE `integration_custom_configs` (
	`connectionId` varchar(32) NOT NULL,
	`mapping` longtext,
	`auth` longtext,
	`lastSample` longtext,
	`lastSampleAt` datetime(3),
	`lastSampleInfo` longtext,
	`receivedCount` int NOT NULL DEFAULT 0,
	`createdAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`updatedAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `integration_custom_configs_connectionId` PRIMARY KEY(`connectionId`)
);
--> statement-breakpoint
ALTER TABLE `integration_custom_configs` ADD CONSTRAINT `integ_custom_cfg_connection_fk` FOREIGN KEY (`connectionId`) REFERENCES `integration_connections`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `orders` MODIFY COLUMN `source` enum('PORTAL','API','BULK_UPLOAD','SHOPIFY','WOOCOMMERCE','ADMIN','ORDER_LINK','EASYORDERS','ZID','SALLA','YOUCAN','CUSTOM') NOT NULL DEFAULT 'PORTAL';
