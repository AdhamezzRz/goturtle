CREATE TABLE `brand_applications` (
	`id` varchar(32) NOT NULL,
	`code` varchar(20) NOT NULL,
	`status` enum('SUBMITTED','CHANGES_REQUESTED','APPROVED','REJECTED') NOT NULL DEFAULT 'SUBMITTED',
	`businessName` varchar(150) NOT NULL,
	`ownerName` varchar(120) NOT NULL,
	`phone` varchar(20) NOT NULL,
	`email` varchar(191) NOT NULL,
	`passwordHash` varchar(100) NOT NULL,
	`businessType` varchar(40) NOT NULL,
	`monthlyOrders` varchar(20) NOT NULL,
	`pickupAddress` varchar(500) NOT NULL,
	`pickupZoneId` varchar(32) NOT NULL,
	`commercialRegNo` varchar(50),
	`taxNumber` varchar(50),
	`locale` enum('ar','en') NOT NULL DEFAULT 'ar',
	`estimate` longtext,
	`referralCode` varchar(16),
	`decisionReason` varchar(1000),
	`reviewedById` varchar(32),
	`reviewedAt` datetime(3),
	`brandId` varchar(32),
	`submittedAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`createdAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`updatedAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `brand_applications_id` PRIMARY KEY(`id`),
	CONSTRAINT `brand_applications_code_unique` UNIQUE(`code`)
);
--> statement-breakpoint
CREATE TABLE `hero_applications` (
	`id` varchar(32) NOT NULL,
	`code` varchar(20) NOT NULL,
	`stage` enum('APPLIED','DOCS_CHECKED','INTERVIEW','TRAINING','ACTIVATED','REJECTED') NOT NULL DEFAULT 'APPLIED',
	`name` varchar(120) NOT NULL,
	`phone` varchar(20) NOT NULL,
	`zoneId` varchar(32) NOT NULL,
	`vehicleType` enum('MOTORCYCLE','SCOOTER','BICYCLE','CAR','VAN','ON_FOOT') NOT NULL DEFAULT 'MOTORCYCLE',
	`nationalId` varchar(14),
	`locale` enum('ar','en') NOT NULL DEFAULT 'ar',
	`referralCode` varchar(16),
	`interviewAt` datetime(3),
	`rejectReason` varchar(1000),
	`reviewedById` varchar(32),
	`courierId` varchar(32),
	`stageChangedAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`createdAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`updatedAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `hero_applications_id` PRIMARY KEY(`id`),
	CONSTRAINT `hero_applications_code_unique` UNIQUE(`code`)
);
--> statement-breakpoint
CREATE TABLE `application_documents` (
	`id` varchar(32) NOT NULL,
	`ownerType` enum('BRAND','HERO') NOT NULL,
	`applicationId` varchar(32) NOT NULL,
	`type` enum('COMMERCIAL_REGISTER','TAX_CARD','NATIONAL_ID_FRONT','NATIONAL_ID_BACK','DRIVING_LICENSE','VEHICLE_LICENSE','CRIMINAL_RECORD','PERSONAL_PHOTO') NOT NULL,
	`url` varchar(500) NOT NULL,
	`mimeType` varchar(100) NOT NULL,
	`sizeBytes` int NOT NULL DEFAULT 0,
	`status` enum('PENDING','ACCEPTED','REJECTED') NOT NULL DEFAULT 'PENDING',
	`reviewNote` varchar(500),
	`reviewedById` varchar(32),
	`reviewedAt` datetime(3),
	`supersededAt` datetime(3),
	`createdAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `application_documents_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `application_events` (
	`id` varchar(32) NOT NULL,
	`ownerType` enum('BRAND','HERO') NOT NULL,
	`applicationId` varchar(32) NOT NULL,
	`kind` varchar(20) NOT NULL,
	`fromStatus` varchar(30),
	`toStatus` varchar(30),
	`body` varchar(2000),
	`internal` boolean NOT NULL DEFAULT false,
	`authorId` varchar(32),
	`authorName` varchar(120),
	`createdAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `application_events_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `training_modules` (
	`id` varchar(32) NOT NULL,
	`titleAr` varchar(200) NOT NULL,
	`titleEn` varchar(200) NOT NULL,
	`bodyAr` text NOT NULL,
	`bodyEn` text NOT NULL,
	`videoUrl` varchar(500),
	`sortOrder` int NOT NULL DEFAULT 0,
	`isActive` boolean NOT NULL DEFAULT true,
	`createdAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`updatedAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `training_modules_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `training_questions` (
	`id` varchar(32) NOT NULL,
	`moduleId` varchar(32),
	`textAr` varchar(500) NOT NULL,
	`textEn` varchar(500) NOT NULL,
	`options` longtext NOT NULL,
	`correctIndex` int NOT NULL,
	`sortOrder` int NOT NULL DEFAULT 0,
	`isActive` boolean NOT NULL DEFAULT true,
	`createdAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`updatedAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `training_questions_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `training_progress` (
	`id` varchar(32) NOT NULL,
	`courierId` varchar(32),
	`heroApplicationId` varchar(32),
	`moduleId` varchar(32) NOT NULL,
	`completedAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `training_progress_id` PRIMARY KEY(`id`),
	CONSTRAINT `tprog_courier_uq` UNIQUE(`courierId`,`moduleId`),
	CONSTRAINT `tprog_app_uq` UNIQUE(`heroApplicationId`,`moduleId`)
);
--> statement-breakpoint
CREATE TABLE `training_attempts` (
	`id` varchar(32) NOT NULL,
	`courierId` varchar(32),
	`heroApplicationId` varchar(32),
	`questionIds` longtext NOT NULL,
	`answers` longtext,
	`totalCount` int NOT NULL,
	`correctCount` int NOT NULL DEFAULT 0,
	`scorePct` int NOT NULL DEFAULT 0,
	`passMarkPct` int NOT NULL,
	`passed` boolean NOT NULL DEFAULT false,
	`submittedAt` datetime(3),
	`createdAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `training_attempts_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `referral_codes` (
	`id` varchar(32) NOT NULL,
	`code` varchar(16) NOT NULL,
	`ownerType` enum('BRAND','COURIER') NOT NULL,
	`ownerId` varchar(32) NOT NULL,
	`createdAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `referral_codes_id` PRIMARY KEY(`id`),
	CONSTRAINT `referral_codes_code_unique` UNIQUE(`code`),
	CONSTRAINT `refcode_owner_uq` UNIQUE(`ownerType`,`ownerId`)
);
--> statement-breakpoint
CREATE TABLE `referrals` (
	`id` varchar(32) NOT NULL,
	`code` varchar(16) NOT NULL,
	`referrerType` enum('BRAND','COURIER') NOT NULL,
	`referrerId` varchar(32) NOT NULL,
	`refereeType` enum('BRAND','COURIER') NOT NULL,
	`refereeName` varchar(150) NOT NULL,
	`brandApplicationId` varchar(32),
	`heroApplicationId` varchar(32),
	`refereeBrandId` varchar(32),
	`refereeCourierId` varchar(32),
	`status` enum('PENDING','JOINED','PAID','VOID') NOT NULL DEFAULT 'PENDING',
	`progressCount` int NOT NULL DEFAULT 0,
	`targetCount` int NOT NULL DEFAULT 0,
	`bonusCents` int NOT NULL DEFAULT 0,
	`ledgerReference` varchar(120),
	`voidReason` varchar(300),
	`joinedAt` datetime(3),
	`paidAt` datetime(3),
	`createdAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`updatedAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `referrals_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
ALTER TABLE `brand_applications` ADD CONSTRAINT `brand_applications_pickupZoneId_zones_id_fk` FOREIGN KEY (`pickupZoneId`) REFERENCES `zones`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `brand_applications` ADD CONSTRAINT `brand_applications_brandId_brands_id_fk` FOREIGN KEY (`brandId`) REFERENCES `brands`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `hero_applications` ADD CONSTRAINT `hero_applications_zoneId_zones_id_fk` FOREIGN KEY (`zoneId`) REFERENCES `zones`(`id`) ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `hero_applications` ADD CONSTRAINT `hero_applications_courierId_couriers_id_fk` FOREIGN KEY (`courierId`) REFERENCES `couriers`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `training_questions` ADD CONSTRAINT `training_questions_moduleId_training_modules_id_fk` FOREIGN KEY (`moduleId`) REFERENCES `training_modules`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `training_progress` ADD CONSTRAINT `training_progress_courierId_couriers_id_fk` FOREIGN KEY (`courierId`) REFERENCES `couriers`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `training_progress` ADD CONSTRAINT `training_progress_heroApplicationId_hero_applications_id_fk` FOREIGN KEY (`heroApplicationId`) REFERENCES `hero_applications`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `training_progress` ADD CONSTRAINT `training_progress_moduleId_training_modules_id_fk` FOREIGN KEY (`moduleId`) REFERENCES `training_modules`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `training_attempts` ADD CONSTRAINT `training_attempts_courierId_couriers_id_fk` FOREIGN KEY (`courierId`) REFERENCES `couriers`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `training_attempts` ADD CONSTRAINT `training_attempts_heroApplicationId_hero_applications_id_fk` FOREIGN KEY (`heroApplicationId`) REFERENCES `hero_applications`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `referrals` ADD CONSTRAINT `referrals_brandApplicationId_brand_applications_id_fk` FOREIGN KEY (`brandApplicationId`) REFERENCES `brand_applications`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `referrals` ADD CONSTRAINT `referrals_heroApplicationId_hero_applications_id_fk` FOREIGN KEY (`heroApplicationId`) REFERENCES `hero_applications`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `referrals` ADD CONSTRAINT `referrals_refereeBrandId_brands_id_fk` FOREIGN KEY (`refereeBrandId`) REFERENCES `brands`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `referrals` ADD CONSTRAINT `referrals_refereeCourierId_couriers_id_fk` FOREIGN KEY (`refereeCourierId`) REFERENCES `couriers`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `bapp_status_idx` ON `brand_applications` (`status`,`submittedAt`);--> statement-breakpoint
CREATE INDEX `bapp_phone_idx` ON `brand_applications` (`phone`);--> statement-breakpoint
CREATE INDEX `bapp_email_idx` ON `brand_applications` (`email`);--> statement-breakpoint
CREATE INDEX `bapp_tax_idx` ON `brand_applications` (`taxNumber`);--> statement-breakpoint
CREATE INDEX `happ_stage_idx` ON `hero_applications` (`stage`,`stageChangedAt`);--> statement-breakpoint
CREATE INDEX `happ_phone_idx` ON `hero_applications` (`phone`);--> statement-breakpoint
CREATE INDEX `adoc_owner_idx` ON `application_documents` (`ownerType`,`applicationId`);--> statement-breakpoint
CREATE INDEX `aevt_owner_idx` ON `application_events` (`ownerType`,`applicationId`,`createdAt`);--> statement-breakpoint
CREATE INDEX `tq_module_idx` ON `training_questions` (`moduleId`);--> statement-breakpoint
CREATE INDEX `tatt_courier_idx` ON `training_attempts` (`courierId`,`createdAt`);--> statement-breakpoint
CREATE INDEX `tatt_app_idx` ON `training_attempts` (`heroApplicationId`,`createdAt`);--> statement-breakpoint
CREATE INDEX `ref_referrer_idx` ON `referrals` (`referrerType`,`referrerId`);--> statement-breakpoint
CREATE INDEX `ref_status_idx` ON `referrals` (`status`);--> statement-breakpoint
CREATE INDEX `ref_brand_idx` ON `referrals` (`refereeBrandId`);--> statement-breakpoint
CREATE INDEX `ref_courier_idx` ON `referrals` (`refereeCourierId`);
