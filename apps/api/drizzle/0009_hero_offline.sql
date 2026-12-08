CREATE TABLE `hero_client_actions` (
	`id` varchar(32) NOT NULL,
	`courierId` varchar(32) NOT NULL,
	`clientActionId` varchar(64) NOT NULL,
	`orderId` varchar(32) NOT NULL,
	`action` varchar(20) NOT NULL,
	`state` varchar(10) NOT NULL DEFAULT 'PENDING',
	`resultStatus` varchar(30),
	`occurredAt` datetime(3),
	`appliedAt` datetime(3),
	`createdAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`updatedAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `hero_client_actions_id` PRIMARY KEY(`id`),
	CONSTRAINT `hero_client_actions_uq` UNIQUE(`courierId`,`clientActionId`)
);
--> statement-breakpoint
ALTER TABLE `hero_client_actions` ADD CONSTRAINT `hero_client_actions_courierId_couriers_id_fk` FOREIGN KEY (`courierId`) REFERENCES `couriers`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `hero_client_actions` ADD CONSTRAINT `hero_client_actions_orderId_orders_id_fk` FOREIGN KEY (`orderId`) REFERENCES `orders`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `hero_client_actions_order_idx` ON `hero_client_actions` (`orderId`);
