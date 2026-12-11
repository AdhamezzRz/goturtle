CREATE TABLE `integration_events` (
	`id` varchar(32) NOT NULL,
	`connectionId` varchar(32) NOT NULL,
	`brandId` varchar(32) NOT NULL,
	`direction` varchar(10) NOT NULL,
	`kind` varchar(40) NOT NULL,
	`topic` varchar(120),
	`origin` varchar(12) NOT NULL DEFAULT 'WEBHOOK',
	`externalId` varchar(100),
	`reference` varchar(100),
	`outcome` varchar(12) NOT NULL,
	`reason` varchar(1000),
	`orderId` varchar(32),
	`trackingNumber` varchar(32),
	`payload` longtext,
	`payloadBytes` int NOT NULL DEFAULT 0,
	`replayable` boolean NOT NULL DEFAULT false,
	`replayOfId` varchar(32),
	`replayedAt` datetime(3),
	`resolvedAt` datetime(3),
	`dedupeKey` varchar(160),
	`attempts` int NOT NULL DEFAULT 1,
	`nextAttemptAt` datetime(3),
	`httpStatus` int,
	`createdAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`updatedAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `integration_events_id` PRIMARY KEY(`id`),
	CONSTRAINT `integ_events_dedupe_uq` UNIQUE(`connectionId`,`dedupeKey`)
);
--> statement-breakpoint
ALTER TABLE `integration_connections` ADD `remoteWebhooks` longtext;--> statement-breakpoint
ALTER TABLE `integration_connections` ADD `lastReconcileAt` datetime(3);--> statement-breakpoint
ALTER TABLE `integration_connections` ADD `lastEventAt` datetime(3);--> statement-breakpoint
ALTER TABLE `integration_events` ADD CONSTRAINT `integration_events_connectionId_integration_connections_id_fk` FOREIGN KEY (`connectionId`) REFERENCES `integration_connections`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `integ_events_conn_idx` ON `integration_events` (`connectionId`,`createdAt`);--> statement-breakpoint
CREATE INDEX `integ_events_brand_idx` ON `integration_events` (`brandId`,`createdAt`);--> statement-breakpoint
CREATE INDEX `integ_events_due_idx` ON `integration_events` (`outcome`,`nextAttemptAt`);--> statement-breakpoint
CREATE INDEX `integ_events_external_idx` ON `integration_events` (`connectionId`,`externalId`);--> statement-breakpoint
CREATE INDEX `integ_events_created_idx` ON `integration_events` (`createdAt`);
