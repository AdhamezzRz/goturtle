-- v1.2 expansion: warehousing & fulfilment (wh_*), hub-to-hub line-haul and intercity lanes (lh_*).
CREATE TABLE `wh_warehouses` (
	`id` varchar(32) NOT NULL,
	`code` varchar(20) NOT NULL,
	`name` varchar(120) NOT NULL,
	`nameAr` varchar(120),
	`hubId` varchar(32) NOT NULL,
	`isActive` boolean NOT NULL DEFAULT true,
	`createdAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`updatedAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `wh_warehouses_id` PRIMARY KEY(`id`),
	CONSTRAINT `wh_warehouses_code_unique` UNIQUE(`code`),
	CONSTRAINT `wh_warehouses_hubId_unique` UNIQUE(`hubId`)
);
--> statement-breakpoint
CREATE TABLE `wh_locations` (
	`id` varchar(32) NOT NULL,
	`warehouseId` varchar(32) NOT NULL,
	`code` varchar(30) NOT NULL,
	`kind` enum('STORAGE','RECEIVING','PACKING','DAMAGED') NOT NULL DEFAULT 'STORAGE',
	`zone` varchar(10),
	`aisle` varchar(10),
	`bin` varchar(10),
	`pickSeq` int NOT NULL DEFAULT 0,
	`isActive` boolean NOT NULL DEFAULT true,
	`createdAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `wh_locations_id` PRIMARY KEY(`id`),
	CONSTRAINT `wh_loc_code_uq` UNIQUE(`warehouseId`,`code`)
);
--> statement-breakpoint
CREATE TABLE `wh_products` (
	`id` varchar(32) NOT NULL,
	`brandId` varchar(32) NOT NULL,
	`sku` varchar(60) NOT NULL,
	`name` varchar(200) NOT NULL,
	`barcode` varchar(60),
	`weightGrams` int NOT NULL DEFAULT 500,
	`dimensionsCm` longtext,
	`photoUrl` varchar(500),
	`unitValueCents` int NOT NULL DEFAULT 0,
	`lowStockThreshold` int NOT NULL DEFAULT 0,
	`isActive` boolean NOT NULL DEFAULT true,
	`createdAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`updatedAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `wh_products_id` PRIMARY KEY(`id`),
	CONSTRAINT `wh_product_sku_uq` UNIQUE(`brandId`,`sku`)
);
--> statement-breakpoint
CREATE TABLE `wh_inbounds` (
	`id` varchar(32) NOT NULL,
	`code` varchar(24) NOT NULL,
	`brandId` varchar(32) NOT NULL,
	`warehouseId` varchar(32) NOT NULL,
	`status` enum('ANNOUNCED','RECEIVING','RECEIVED','CANCELLED') NOT NULL DEFAULT 'ANNOUNCED',
	`expectedDate` date,
	`reference` varchar(100),
	`notes` varchar(1000),
	`expectedUnits` int NOT NULL DEFAULT 0,
	`receivedUnits` int NOT NULL DEFAULT 0,
	`damagedUnits` int NOT NULL DEFAULT 0,
	`receivedAt` datetime(3),
	`receivedById` varchar(32),
	`createdById` varchar(32),
	`createdAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`updatedAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `wh_inbounds_id` PRIMARY KEY(`id`),
	CONSTRAINT `wh_inbounds_code_unique` UNIQUE(`code`)
);
--> statement-breakpoint
CREATE TABLE `wh_inbound_items` (
	`id` varchar(32) NOT NULL,
	`inboundId` varchar(32) NOT NULL,
	`productId` varchar(32) NOT NULL,
	`expectedQty` int NOT NULL,
	`receivedQty` int NOT NULL DEFAULT 0,
	`damagedQty` int NOT NULL DEFAULT 0,
	CONSTRAINT `wh_inbound_items_id` PRIMARY KEY(`id`),
	CONSTRAINT `wh_inb_item_uq` UNIQUE(`inboundId`,`productId`)
);
--> statement-breakpoint
CREATE TABLE `wh_stock_balances` (
	`id` varchar(32) NOT NULL,
	`productId` varchar(32) NOT NULL,
	`locationId` varchar(32) NOT NULL,
	`warehouseId` varchar(32) NOT NULL,
	`brandId` varchar(32) NOT NULL,
	`onHand` int NOT NULL DEFAULT 0,
	`reserved` int NOT NULL DEFAULT 0,
	`updatedAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `wh_stock_balances_id` PRIMARY KEY(`id`),
	CONSTRAINT `wh_bal_product_loc_uq` UNIQUE(`productId`,`locationId`),
	CONSTRAINT `wh_bal_non_negative` CHECK(`onHand` >= 0 and `reserved` >= 0 and `reserved` <= `onHand`)
);
--> statement-breakpoint
CREATE TABLE `wh_stock_movements` (
	`id` varchar(32) NOT NULL,
	`productId` varchar(32) NOT NULL,
	`brandId` varchar(32) NOT NULL,
	`warehouseId` varchar(32) NOT NULL,
	`locationId` varchar(32) NOT NULL,
	`type` enum('RECEIVED','PUT_AWAY','RESERVED','UNRESERVED','PICKED','PACKED','SHIPPED','RETURNED','ADJUSTED','DAMAGED') NOT NULL,
	`qty` int NOT NULL,
	`onHandDelta` int NOT NULL DEFAULT 0,
	`reservedDelta` int NOT NULL DEFAULT 0,
	`refType` varchar(20),
	`refId` varchar(32),
	`reason` varchar(60),
	`note` varchar(500),
	`actorId` varchar(32),
	`actorName` varchar(150),
	`createdAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `wh_stock_movements_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `wh_orders` (
	`id` varchar(32) NOT NULL,
	`code` varchar(24) NOT NULL,
	`brandId` varchar(32) NOT NULL,
	`warehouseId` varchar(32) NOT NULL,
	`status` enum('RESERVED','PICKING','PICKED','HANDED_OFF','RETURNED','CANCELLED') NOT NULL DEFAULT 'RESERVED',
	`brandReference` varchar(100),
	`recipientName` varchar(150) NOT NULL,
	`recipientPhone` varchar(20) NOT NULL,
	`delivery` longtext NOT NULL,
	`unitsCount` int NOT NULL DEFAULT 0,
	`weightGrams` int NOT NULL DEFAULT 0,
	`orderId` varchar(32),
	`trackingNumber` varchar(16),
	`notes` varchar(1000),
	`pickedAt` datetime(3),
	`handedOffAt` datetime(3),
	`returnedAt` datetime(3),
	`cancelledAt` datetime(3),
	`createdById` varchar(32),
	`createdAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`updatedAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `wh_orders_id` PRIMARY KEY(`id`),
	CONSTRAINT `wh_orders_code_unique` UNIQUE(`code`),
	CONSTRAINT `wh_order_brand_ref_uq` UNIQUE(`brandId`,`brandReference`)
);
--> statement-breakpoint
CREATE TABLE `wh_order_items` (
	`id` varchar(32) NOT NULL,
	`fulfillmentId` varchar(32) NOT NULL,
	`productId` varchar(32) NOT NULL,
	`qty` int NOT NULL,
	`pickedQty` int NOT NULL DEFAULT 0,
	`restockedQty` int NOT NULL DEFAULT 0,
	`damagedQty` int NOT NULL DEFAULT 0,
	CONSTRAINT `wh_order_items_id` PRIMARY KEY(`id`),
	CONSTRAINT `wh_order_item_uq` UNIQUE(`fulfillmentId`,`productId`)
);
--> statement-breakpoint
CREATE TABLE `wh_allocations` (
	`id` varchar(32) NOT NULL,
	`fulfillmentId` varchar(32) NOT NULL,
	`itemId` varchar(32) NOT NULL,
	`productId` varchar(32) NOT NULL,
	`locationId` varchar(32) NOT NULL,
	`qty` int NOT NULL,
	`pickedQty` int NOT NULL DEFAULT 0,
	CONSTRAINT `wh_allocations_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `wh_charges` (
	`id` varchar(32) NOT NULL,
	`brandId` varchar(32) NOT NULL,
	`type` enum('INBOUND','PICK_PACK','STORAGE') NOT NULL,
	`reference` varchar(120) NOT NULL,
	`day` date NOT NULL,
	`units` int NOT NULL DEFAULT 0,
	`feeCents` int NOT NULL DEFAULT 0,
	`vatCents` int NOT NULL DEFAULT 0,
	`totalCents` int NOT NULL DEFAULT 0,
	`refId` varchar(32),
	`description` varchar(300) NOT NULL,
	`createdAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `wh_charges_id` PRIMARY KEY(`id`),
	CONSTRAINT `wh_charges_reference_unique` UNIQUE(`reference`)
);
--> statement-breakpoint
CREATE TABLE `lh_metros` (
	`id` varchar(32) NOT NULL,
	`code` varchar(20) NOT NULL,
	`nameEn` varchar(100) NOT NULL,
	`nameAr` varchar(100) NOT NULL,
	`gatewayHubId` varchar(32),
	`isActive` boolean NOT NULL DEFAULT true,
	`createdAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`updatedAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `lh_metros_id` PRIMARY KEY(`id`),
	CONSTRAINT `lh_metros_code_unique` UNIQUE(`code`)
);
--> statement-breakpoint
CREATE TABLE `lh_metro_cities` (
	`cityId` varchar(32) NOT NULL,
	`metroId` varchar(32) NOT NULL,
	CONSTRAINT `lh_metro_cities_cityId` PRIMARY KEY(`cityId`)
);
--> statement-breakpoint
CREATE TABLE `lh_lanes` (
	`id` varchar(32) NOT NULL,
	`originMetroId` varchar(32) NOT NULL,
	`destMetroId` varchar(32) NOT NULL,
	`tier` enum('A','B','C','D') NOT NULL DEFAULT 'D',
	`promiseHours` int NOT NULL DEFAULT 48,
	`cutoffHour` int NOT NULL DEFAULT 16,
	`isActive` boolean NOT NULL DEFAULT true,
	`createdAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`updatedAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `lh_lanes_id` PRIMARY KEY(`id`),
	CONSTRAINT `lh_lane_uq` UNIQUE(`originMetroId`,`destMetroId`)
);
--> statement-breakpoint
CREATE TABLE `lh_manifests` (
	`id` varchar(32) NOT NULL,
	`code` varchar(24) NOT NULL,
	`originHubId` varchar(32) NOT NULL,
	`destHubId` varchar(32) NOT NULL,
	`status` enum('OPEN','IN_TRANSIT','RECEIVING','COMPLETED','CANCELLED') NOT NULL DEFAULT 'OPEN',
	`vehicleType` varchar(20),
	`vehiclePlate` varchar(20),
	`driverName` varchar(120),
	`driverPhone` varchar(20),
	`notes` varchar(1000),
	`bagsCount` int NOT NULL DEFAULT 0,
	`ordersCount` int NOT NULL DEFAULT 0,
	`receivedCount` int NOT NULL DEFAULT 0,
	`missingCount` int NOT NULL DEFAULT 0,
	`extraCount` int NOT NULL DEFAULT 0,
	`damagedCount` int NOT NULL DEFAULT 0,
	`dispatchedAt` datetime(3),
	`arrivedAt` datetime(3),
	`completedAt` datetime(3),
	`dispatchedById` varchar(32),
	`receivedById` varchar(32),
	`createdById` varchar(32),
	`createdAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`updatedAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `lh_manifests_id` PRIMARY KEY(`id`),
	CONSTRAINT `lh_manifests_code_unique` UNIQUE(`code`)
);
--> statement-breakpoint
CREATE TABLE `lh_bags` (
	`id` varchar(32) NOT NULL,
	`code` varchar(24) NOT NULL,
	`originHubId` varchar(32) NOT NULL,
	`destHubId` varchar(32) NOT NULL,
	`manifestId` varchar(32),
	`status` enum('OPEN','SEALED','IN_TRANSIT','RECEIVED','MISSING') NOT NULL DEFAULT 'OPEN',
	`sealNumber` varchar(40),
	`ordersCount` int NOT NULL DEFAULT 0,
	`sealedAt` datetime(3),
	`receivedAt` datetime(3),
	`createdById` varchar(32),
	`createdAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`updatedAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `lh_bags_id` PRIMARY KEY(`id`),
	CONSTRAINT `lh_bags_code_unique` UNIQUE(`code`)
);
--> statement-breakpoint
CREATE TABLE `lh_items` (
	`id` varchar(32) NOT NULL,
	`bagId` varchar(32),
	`manifestId` varchar(32),
	`orderId` varchar(32) NOT NULL,
	`status` enum('BAGGED','IN_TRANSIT','RECEIVED','DAMAGED','MISSING','EXTRA') NOT NULL DEFAULT 'BAGGED',
	`note` varchar(500),
	`scannedById` varchar(32),
	`receivedById` varchar(32),
	`receivedAt` datetime(3),
	`createdAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`updatedAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `lh_items_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
ALTER TABLE `wh_warehouses` ADD CONSTRAINT `wh_warehouses_hubId_hubs_id_fk` FOREIGN KEY (`hubId`) REFERENCES `hubs`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `wh_locations` ADD CONSTRAINT `wh_locations_warehouseId_wh_warehouses_id_fk` FOREIGN KEY (`warehouseId`) REFERENCES `wh_warehouses`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `wh_products` ADD CONSTRAINT `wh_products_brandId_brands_id_fk` FOREIGN KEY (`brandId`) REFERENCES `brands`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `wh_inbounds` ADD CONSTRAINT `wh_inbounds_brandId_brands_id_fk` FOREIGN KEY (`brandId`) REFERENCES `brands`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `wh_inbounds` ADD CONSTRAINT `wh_inbounds_warehouseId_wh_warehouses_id_fk` FOREIGN KEY (`warehouseId`) REFERENCES `wh_warehouses`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `wh_inbound_items` ADD CONSTRAINT `wh_inbound_items_inboundId_wh_inbounds_id_fk` FOREIGN KEY (`inboundId`) REFERENCES `wh_inbounds`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `wh_inbound_items` ADD CONSTRAINT `wh_inbound_items_productId_wh_products_id_fk` FOREIGN KEY (`productId`) REFERENCES `wh_products`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `wh_stock_balances` ADD CONSTRAINT `wh_stock_balances_productId_wh_products_id_fk` FOREIGN KEY (`productId`) REFERENCES `wh_products`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `wh_stock_balances` ADD CONSTRAINT `wh_stock_balances_locationId_wh_locations_id_fk` FOREIGN KEY (`locationId`) REFERENCES `wh_locations`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `wh_stock_balances` ADD CONSTRAINT `wh_stock_balances_warehouseId_wh_warehouses_id_fk` FOREIGN KEY (`warehouseId`) REFERENCES `wh_warehouses`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `wh_stock_balances` ADD CONSTRAINT `wh_stock_balances_brandId_brands_id_fk` FOREIGN KEY (`brandId`) REFERENCES `brands`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `wh_stock_movements` ADD CONSTRAINT `wh_stock_movements_productId_wh_products_id_fk` FOREIGN KEY (`productId`) REFERENCES `wh_products`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `wh_stock_movements` ADD CONSTRAINT `wh_stock_movements_brandId_brands_id_fk` FOREIGN KEY (`brandId`) REFERENCES `brands`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `wh_stock_movements` ADD CONSTRAINT `wh_stock_movements_warehouseId_wh_warehouses_id_fk` FOREIGN KEY (`warehouseId`) REFERENCES `wh_warehouses`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `wh_stock_movements` ADD CONSTRAINT `wh_stock_movements_locationId_wh_locations_id_fk` FOREIGN KEY (`locationId`) REFERENCES `wh_locations`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `wh_orders` ADD CONSTRAINT `wh_orders_brandId_brands_id_fk` FOREIGN KEY (`brandId`) REFERENCES `brands`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `wh_orders` ADD CONSTRAINT `wh_orders_warehouseId_wh_warehouses_id_fk` FOREIGN KEY (`warehouseId`) REFERENCES `wh_warehouses`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `wh_orders` ADD CONSTRAINT `wh_orders_orderId_orders_id_fk` FOREIGN KEY (`orderId`) REFERENCES `orders`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `wh_order_items` ADD CONSTRAINT `wh_order_items_fulfillmentId_wh_orders_id_fk` FOREIGN KEY (`fulfillmentId`) REFERENCES `wh_orders`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `wh_order_items` ADD CONSTRAINT `wh_order_items_productId_wh_products_id_fk` FOREIGN KEY (`productId`) REFERENCES `wh_products`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `wh_allocations` ADD CONSTRAINT `wh_allocations_fulfillmentId_wh_orders_id_fk` FOREIGN KEY (`fulfillmentId`) REFERENCES `wh_orders`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `wh_allocations` ADD CONSTRAINT `wh_allocations_itemId_wh_order_items_id_fk` FOREIGN KEY (`itemId`) REFERENCES `wh_order_items`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `wh_allocations` ADD CONSTRAINT `wh_allocations_productId_wh_products_id_fk` FOREIGN KEY (`productId`) REFERENCES `wh_products`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `wh_allocations` ADD CONSTRAINT `wh_allocations_locationId_wh_locations_id_fk` FOREIGN KEY (`locationId`) REFERENCES `wh_locations`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `wh_charges` ADD CONSTRAINT `wh_charges_brandId_brands_id_fk` FOREIGN KEY (`brandId`) REFERENCES `brands`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `lh_metros` ADD CONSTRAINT `lh_metros_gatewayHubId_hubs_id_fk` FOREIGN KEY (`gatewayHubId`) REFERENCES `hubs`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `lh_metro_cities` ADD CONSTRAINT `lh_metro_cities_cityId_cities_id_fk` FOREIGN KEY (`cityId`) REFERENCES `cities`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `lh_metro_cities` ADD CONSTRAINT `lh_metro_cities_metroId_lh_metros_id_fk` FOREIGN KEY (`metroId`) REFERENCES `lh_metros`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `lh_lanes` ADD CONSTRAINT `lh_lanes_originMetroId_lh_metros_id_fk` FOREIGN KEY (`originMetroId`) REFERENCES `lh_metros`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `lh_lanes` ADD CONSTRAINT `lh_lanes_destMetroId_lh_metros_id_fk` FOREIGN KEY (`destMetroId`) REFERENCES `lh_metros`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `lh_manifests` ADD CONSTRAINT `lh_manifests_originHubId_hubs_id_fk` FOREIGN KEY (`originHubId`) REFERENCES `hubs`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `lh_manifests` ADD CONSTRAINT `lh_manifests_destHubId_hubs_id_fk` FOREIGN KEY (`destHubId`) REFERENCES `hubs`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `lh_bags` ADD CONSTRAINT `lh_bags_originHubId_hubs_id_fk` FOREIGN KEY (`originHubId`) REFERENCES `hubs`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `lh_bags` ADD CONSTRAINT `lh_bags_destHubId_hubs_id_fk` FOREIGN KEY (`destHubId`) REFERENCES `hubs`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `lh_bags` ADD CONSTRAINT `lh_bags_manifestId_lh_manifests_id_fk` FOREIGN KEY (`manifestId`) REFERENCES `lh_manifests`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `lh_items` ADD CONSTRAINT `lh_items_bagId_lh_bags_id_fk` FOREIGN KEY (`bagId`) REFERENCES `lh_bags`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `lh_items` ADD CONSTRAINT `lh_items_manifestId_lh_manifests_id_fk` FOREIGN KEY (`manifestId`) REFERENCES `lh_manifests`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `lh_items` ADD CONSTRAINT `lh_items_orderId_orders_id_fk` FOREIGN KEY (`orderId`) REFERENCES `orders`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `wh_product_barcode_idx` ON `wh_products` (`barcode`);--> statement-breakpoint
CREATE INDEX `wh_inb_brand_status_idx` ON `wh_inbounds` (`brandId`,`status`);--> statement-breakpoint
CREATE INDEX `wh_inb_wh_status_idx` ON `wh_inbounds` (`warehouseId`,`status`);--> statement-breakpoint
CREATE INDEX `wh_bal_wh_idx` ON `wh_stock_balances` (`warehouseId`);--> statement-breakpoint
CREATE INDEX `wh_bal_brand_idx` ON `wh_stock_balances` (`brandId`);--> statement-breakpoint
CREATE INDEX `wh_mov_product_time_idx` ON `wh_stock_movements` (`productId`,`createdAt`);--> statement-breakpoint
CREATE INDEX `wh_mov_brand_time_idx` ON `wh_stock_movements` (`brandId`,`createdAt`);--> statement-breakpoint
CREATE INDEX `wh_mov_ref_idx` ON `wh_stock_movements` (`refType`,`refId`);--> statement-breakpoint
CREATE INDEX `wh_order_brand_status_idx` ON `wh_orders` (`brandId`,`status`);--> statement-breakpoint
CREATE INDEX `wh_order_wh_status_idx` ON `wh_orders` (`warehouseId`,`status`);--> statement-breakpoint
CREATE INDEX `wh_order_order_idx` ON `wh_orders` (`orderId`);--> statement-breakpoint
CREATE INDEX `wh_alloc_order_idx` ON `wh_allocations` (`fulfillmentId`);--> statement-breakpoint
CREATE INDEX `wh_alloc_loc_idx` ON `wh_allocations` (`locationId`);--> statement-breakpoint
CREATE INDEX `wh_charge_brand_time_idx` ON `wh_charges` (`brandId`,`createdAt`);--> statement-breakpoint
CREATE INDEX `wh_charge_type_day_idx` ON `wh_charges` (`type`,`day`);--> statement-breakpoint
CREATE INDEX `lh_metro_city_idx` ON `lh_metro_cities` (`metroId`);--> statement-breakpoint
CREATE INDEX `lh_man_origin_status_idx` ON `lh_manifests` (`originHubId`,`status`);--> statement-breakpoint
CREATE INDEX `lh_man_dest_status_idx` ON `lh_manifests` (`destHubId`,`status`);--> statement-breakpoint
CREATE INDEX `lh_bag_manifest_idx` ON `lh_bags` (`manifestId`);--> statement-breakpoint
CREATE INDEX `lh_bag_origin_status_idx` ON `lh_bags` (`originHubId`,`status`);--> statement-breakpoint
CREATE INDEX `lh_item_order_idx` ON `lh_items` (`orderId`,`status`);--> statement-breakpoint
CREATE INDEX `lh_item_bag_idx` ON `lh_items` (`bagId`);--> statement-breakpoint
CREATE INDEX `lh_item_manifest_idx` ON `lh_items` (`manifestId`,`status`);
