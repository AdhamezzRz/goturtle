CREATE TABLE `hero_incidents` (
	`id` varchar(32) NOT NULL,
	`code` varchar(24) NOT NULL,
	`courierId` varchar(32) NOT NULL,
	`hubId` varchar(32),
	`orderId` varchar(32),
	`type` enum('SOS','ACCIDENT','ROBBERY','HEALTH','CUSTOMER_AGGRESSIVE','VEHICLE_BREAKDOWN','PARCEL_DAMAGED','ADDRESS_PROBLEM','OTHER') NOT NULL,
	`status` enum('OPEN','ACKNOWLEDGED','RESOLVED','CANCELLED') NOT NULL DEFAULT 'OPEN',
	`clientRef` varchar(40),
	`note` varchar(1000),
	`photoUrl` varchar(500),
	`lat` double,
	`lng` double,
	`accuracyM` double,
	`lastLat` double,
	`lastLng` double,
	`lastAccuracyM` double,
	`lastPositionAt` datetime(3),
	`ticketId` varchar(32),
	`acknowledgedAt` datetime(3),
	`acknowledgedById` varchar(32),
	`resolvedAt` datetime(3),
	`resolvedById` varchar(32),
	`resolutionNote` varchar(1000),
	`cancelledAt` datetime(3),
	`createdAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`updatedAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `hero_incidents_id` PRIMARY KEY(`id`),
	CONSTRAINT `hero_incidents_code_unique` UNIQUE(`code`),
	CONSTRAINT `hinc_courier_ref_uq` UNIQUE(`courierId`,`clientRef`)
);
--> statement-breakpoint
CREATE TABLE `hero_incident_positions` (
	`id` varchar(32) NOT NULL,
	`incidentId` varchar(32) NOT NULL,
	`lat` double NOT NULL,
	`lng` double NOT NULL,
	`accuracyM` double,
	`battery` int,
	`recordedAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `hero_incident_positions_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
ALTER TABLE `hero_incidents` ADD CONSTRAINT `hero_incidents_courierId_couriers_id_fk` FOREIGN KEY (`courierId`) REFERENCES `couriers`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `hero_incidents` ADD CONSTRAINT `hero_incidents_hubId_hubs_id_fk` FOREIGN KEY (`hubId`) REFERENCES `hubs`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `hero_incidents` ADD CONSTRAINT `hero_incidents_orderId_orders_id_fk` FOREIGN KEY (`orderId`) REFERENCES `orders`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `hero_incidents` ADD CONSTRAINT `hero_incidents_ticketId_tickets_id_fk` FOREIGN KEY (`ticketId`) REFERENCES `tickets`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `hero_incidents` ADD CONSTRAINT `hero_incidents_acknowledgedById_users_id_fk` FOREIGN KEY (`acknowledgedById`) REFERENCES `users`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `hero_incidents` ADD CONSTRAINT `hero_incidents_resolvedById_users_id_fk` FOREIGN KEY (`resolvedById`) REFERENCES `users`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `hero_incident_positions` ADD CONSTRAINT `hero_incident_positions_incidentId_hero_incidents_id_fk` FOREIGN KEY (`incidentId`) REFERENCES `hero_incidents`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `hinc_status_time_idx` ON `hero_incidents` (`status`,`createdAt`);--> statement-breakpoint
CREATE INDEX `hinc_courier_time_idx` ON `hero_incidents` (`courierId`,`createdAt`);--> statement-breakpoint
CREATE INDEX `hinc_hub_status_idx` ON `hero_incidents` (`hubId`,`status`);--> statement-breakpoint
CREATE INDEX `hincpos_incident_time_idx` ON `hero_incident_positions` (`incidentId`,`recordedAt`);
