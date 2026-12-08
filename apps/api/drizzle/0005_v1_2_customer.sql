CREATE TABLE `message_opt_outs` (
	`id` varchar(32) NOT NULL,
	`phone` varchar(20) NOT NULL,
	`source` varchar(20) NOT NULL DEFAULT 'WHATSAPP',
	`note` varchar(300),
	`createdById` varchar(32),
	`createdAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `message_opt_outs_id` PRIMARY KEY(`id`),
	CONSTRAINT `message_opt_outs_phone_unique` UNIQUE(`phone`)
);
--> statement-breakpoint
CREATE TABLE `order_delivery_preferences` (
	`orderId` varchar(32) NOT NULL,
	`customerId` varchar(32) NOT NULL,
	`leaveWith` varchar(12) NOT NULL DEFAULT 'NONE',
	`leaveWithName` varchar(100),
	`safePlaceNote` varchar(200),
	`callBeforeArrival` boolean NOT NULL DEFAULT false,
	`doNotRingBell` boolean NOT NULL DEFAULT false,
	`timeWindow` varchar(12) NOT NULL DEFAULT 'ANY',
	`altPhone` varchar(20),
	`landmark` varchar(200),
	`source` varchar(12) NOT NULL DEFAULT 'TRACKING',
	`createdAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`updatedAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `order_delivery_preferences_orderId` PRIMARY KEY(`orderId`)
);
--> statement-breakpoint
CREATE TABLE `customer_delivery_preferences` (
	`customerId` varchar(32) NOT NULL,
	`leaveWith` varchar(12) NOT NULL DEFAULT 'NONE',
	`leaveWithName` varchar(100),
	`safePlaceNote` varchar(200),
	`callBeforeArrival` boolean NOT NULL DEFAULT false,
	`doNotRingBell` boolean NOT NULL DEFAULT false,
	`timeWindow` varchar(12) NOT NULL DEFAULT 'ANY',
	`altPhone` varchar(20),
	`landmark` varchar(200),
	`zoneId` varchar(32),
	`createdAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`updatedAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `customer_delivery_preferences_customerId` PRIMARY KEY(`customerId`)
);
--> statement-breakpoint
CREATE TABLE `brand_return_policies` (
	`brandId` varchar(32) NOT NULL,
	`enabled` boolean NOT NULL DEFAULT true,
	`windowDays` int NOT NULL DEFAULT 14,
	`allowedReasons` longtext,
	`feePayer` varchar(10) NOT NULL DEFAULT 'CUSTOMER',
	`exchangeAllowed` boolean NOT NULL DEFAULT true,
	`autoApprove` boolean NOT NULL DEFAULT false,
	`updatedById` varchar(32),
	`createdAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`updatedAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `brand_return_policies_brandId` PRIMARY KEY(`brandId`)
);
--> statement-breakpoint
CREATE TABLE `return_requests` (
	`id` varchar(32) NOT NULL,
	`code` varchar(24) NOT NULL,
	`orderId` varchar(32) NOT NULL,
	`brandId` varchar(32) NOT NULL,
	`customerId` varchar(32) NOT NULL,
	`type` varchar(10) NOT NULL DEFAULT 'RETURN',
	`reason` varchar(30) NOT NULL,
	`note` varchar(1000),
	`photos` longtext,
	`status` varchar(12) NOT NULL DEFAULT 'REQUESTED',
	`feePayer` varchar(10) NOT NULL DEFAULT 'CUSTOMER',
	`feeCents` int NOT NULL DEFAULT 0,
	`source` varchar(12) NOT NULL DEFAULT 'TRACKING',
	`returnOrderId` varchar(32),
	`decidedById` varchar(32),
	`decidedAt` datetime(3),
	`decisionNote` varchar(500),
	`autoApproved` boolean NOT NULL DEFAULT false,
	`completedAt` datetime(3),
	`createdAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`updatedAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `return_requests_id` PRIMARY KEY(`id`),
	CONSTRAINT `return_requests_code_unique` UNIQUE(`code`)
);
--> statement-breakpoint
CREATE TABLE `bot_sessions` (
	`id` varchar(32) NOT NULL,
	`phone` varchar(20) NOT NULL,
	`channel` varchar(12) NOT NULL DEFAULT 'WHATSAPP',
	`locale` enum('ar','en') NOT NULL DEFAULT 'ar',
	`state` varchar(30) NOT NULL DEFAULT 'IDLE',
	`context` longtext,
	`customerId` varchar(32),
	`ticketId` varchar(32),
	`windowStartedAt` datetime(3),
	`windowCount` int NOT NULL DEFAULT 0,
	`lastInboundAt` datetime(3),
	`createdAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`updatedAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `bot_sessions_id` PRIMARY KEY(`id`),
	CONSTRAINT `bot_session_phone_uq` UNIQUE(`phone`,`channel`)
);
--> statement-breakpoint
CREATE TABLE `bot_messages` (
	`id` varchar(32) NOT NULL,
	`sessionId` varchar(32) NOT NULL,
	`direction` varchar(3) NOT NULL,
	`body` text NOT NULL,
	`intent` varchar(30),
	`providerMessageId` varchar(120),
	`createdAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `bot_messages_id` PRIMARY KEY(`id`),
	CONSTRAINT `bot_messages_providerMessageId_unique` UNIQUE(`providerMessageId`)
);
--> statement-breakpoint
ALTER TABLE `notifications` ADD `deliveredAt` datetime(3);--> statement-breakpoint
ALTER TABLE `notifications` ADD `nextAttemptAt` datetime(3);--> statement-breakpoint
ALTER TABLE `notifications` ADD `fallbackId` varchar(32);--> statement-breakpoint
ALTER TABLE `order_delivery_preferences` ADD CONSTRAINT `order_delivery_preferences_orderId_orders_id_fk` FOREIGN KEY (`orderId`) REFERENCES `orders`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `order_delivery_preferences` ADD CONSTRAINT `order_delivery_preferences_customerId_customers_id_fk` FOREIGN KEY (`customerId`) REFERENCES `customers`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `customer_delivery_preferences` ADD CONSTRAINT `customer_delivery_preferences_customerId_customers_id_fk` FOREIGN KEY (`customerId`) REFERENCES `customers`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `brand_return_policies` ADD CONSTRAINT `brand_return_policies_brandId_brands_id_fk` FOREIGN KEY (`brandId`) REFERENCES `brands`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `return_requests` ADD CONSTRAINT `return_requests_orderId_orders_id_fk` FOREIGN KEY (`orderId`) REFERENCES `orders`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `return_requests` ADD CONSTRAINT `return_requests_brandId_brands_id_fk` FOREIGN KEY (`brandId`) REFERENCES `brands`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `return_requests` ADD CONSTRAINT `return_requests_customerId_customers_id_fk` FOREIGN KEY (`customerId`) REFERENCES `customers`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `return_requests` ADD CONSTRAINT `return_requests_returnOrderId_orders_id_fk` FOREIGN KEY (`returnOrderId`) REFERENCES `orders`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `bot_messages` ADD CONSTRAINT `bot_messages_sessionId_bot_sessions_id_fk` FOREIGN KEY (`sessionId`) REFERENCES `bot_sessions`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `notif_provider_msg_idx` ON `notifications` (`providerMessageId`);--> statement-breakpoint
CREATE INDEX `notif_channel_time_idx` ON `notifications` (`channel`,`createdAt`);--> statement-breakpoint
CREATE INDEX `rr_brand_status_idx` ON `return_requests` (`brandId`,`status`,`createdAt`);--> statement-breakpoint
CREATE INDEX `rr_status_time_idx` ON `return_requests` (`status`,`createdAt`);--> statement-breakpoint
CREATE INDEX `rr_order_idx` ON `return_requests` (`orderId`);--> statement-breakpoint
CREATE INDEX `rr_return_order_idx` ON `return_requests` (`returnOrderId`);--> statement-breakpoint
CREATE INDEX `bot_session_time_idx` ON `bot_sessions` (`lastInboundAt`);--> statement-breakpoint
CREATE INDEX `bot_msg_session_idx` ON `bot_messages` (`sessionId`,`createdAt`);
