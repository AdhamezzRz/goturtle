CREATE TABLE `user_two_factor` (
	`userId` varchar(32) NOT NULL,
	`secret` varchar(300) NOT NULL,
	`enabledAt` datetime(3),
	`recoveryCodes` longtext NOT NULL,
	`lastStep` int NOT NULL DEFAULT 0,
	`createdAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`updatedAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `user_two_factor_userId` PRIMARY KEY(`userId`)
);
--> statement-breakpoint
CREATE TABLE `auth_sessions` (
	`id` varchar(32) NOT NULL,
	`userId` varchar(32) NOT NULL,
	`deviceHash` varchar(64) NOT NULL,
	`device` varchar(40),
	`browser` varchar(60),
	`os` varchar(60),
	`userAgent` varchar(300),
	`ip` varchar(64),
	`lastIp` varchar(64),
	`twoFactor` boolean NOT NULL DEFAULT false,
	`lastUsedAt` datetime(3) NOT NULL,
	`expiresAt` datetime(3) NOT NULL,
	`revokedAt` datetime(3),
	`revokedReason` varchar(30),
	`createdAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `auth_sessions_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `login_attempts` (
	`id` varchar(32) NOT NULL,
	`identifier` varchar(191) NOT NULL,
	`userId` varchar(32),
	`ip` varchar(64),
	`userAgent` varchar(300),
	`success` boolean NOT NULL DEFAULT false,
	`reason` varchar(30),
	`createdAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `login_attempts_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `login_locks` (
	`id` varchar(32) NOT NULL,
	`scope` varchar(10) NOT NULL,
	`subject` varchar(191) NOT NULL,
	`label` varchar(191),
	`userId` varchar(32),
	`failures` int NOT NULL DEFAULT 0,
	`windowStartedAt` datetime(3) NOT NULL,
	`level` int NOT NULL DEFAULT 0,
	`lockedUntil` datetime(3),
	`lastFailureAt` datetime(3),
	`createdAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`updatedAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `login_locks_id` PRIMARY KEY(`id`),
	CONSTRAINT `login_locks_uq` UNIQUE(`scope`,`subject`)
);
--> statement-breakpoint
CREATE TABLE `backups` (
	`id` varchar(32) NOT NULL,
	`fileName` varchar(120) NOT NULL,
	`kind` varchar(20) NOT NULL,
	`status` varchar(20) NOT NULL DEFAULT 'RUNNING',
	`day` date,
	`sizeBytes` bigint NOT NULL DEFAULT 0,
	`checksum` varchar(64),
	`tables` longtext,
	`tablesDone` int NOT NULL DEFAULT 0,
	`rowsTotal` bigint NOT NULL DEFAULT 0,
	`cursor` longtext,
	`slices` int NOT NULL DEFAULT 0,
	`appVersion` varchar(20),
	`schemaVersion` varchar(80),
	`leaseUntil` datetime(3),
	`error` varchar(1000),
	`createdById` varchar(32),
	`startedAt` datetime(3) NOT NULL,
	`completedAt` datetime(3),
	`createdAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `backups_id` PRIMARY KEY(`id`),
	CONSTRAINT `backups_fileName_unique` UNIQUE(`fileName`)
);
--> statement-breakpoint
CREATE TABLE `backup_restores` (
	`id` varchar(32) NOT NULL,
	`backupId` varchar(32) NOT NULL,
	`fileName` varchar(120) NOT NULL,
	`status` varchar(20) NOT NULL DEFAULT 'PREPARING',
	`safetyBackupId` varchar(32),
	`tablesRestored` int NOT NULL DEFAULT 0,
	`rowsRestored` bigint NOT NULL DEFAULT 0,
	`error` varchar(1000),
	`requestedById` varchar(32),
	`requestedByName` varchar(120),
	`startedAt` datetime(3) NOT NULL,
	`completedAt` datetime(3),
	CONSTRAINT `backup_restores_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `error_events` (
	`id` varchar(32) NOT NULL,
	`fingerprint` varchar(64) NOT NULL,
	`kind` varchar(10) NOT NULL,
	`name` varchar(120) NOT NULL,
	`message` varchar(1000) NOT NULL,
	`stack` text,
	`method` varchar(10),
	`path` varchar(300),
	`statusCode` int,
	`jobName` varchar(60),
	`context` longtext,
	`count` int NOT NULL DEFAULT 1,
	`windowStartedAt` datetime(3) NOT NULL,
	`windowCount` int NOT NULL DEFAULT 1,
	`status` varchar(12) NOT NULL DEFAULT 'OPEN',
	`firstSeenAt` datetime(3) NOT NULL,
	`lastSeenAt` datetime(3) NOT NULL,
	`lastAlertAt` datetime(3),
	`resolvedAt` datetime(3),
	`resolvedById` varchar(32),
	`resolutionNote` varchar(500),
	CONSTRAINT `error_events_id` PRIMARY KEY(`id`),
	CONSTRAINT `error_events_fingerprint_unique` UNIQUE(`fingerprint`)
);
--> statement-breakpoint
CREATE TABLE `status_daily` (
	`day` date NOT NULL,
	`component` varchar(30) NOT NULL,
	`ok` int NOT NULL DEFAULT 0,
	`degraded` int NOT NULL DEFAULT 0,
	`down` int NOT NULL DEFAULT 0,
	CONSTRAINT `status_daily_day_component_pk` PRIMARY KEY(`day`,`component`)
);
--> statement-breakpoint
CREATE TABLE `status_incidents` (
	`id` varchar(32) NOT NULL,
	`title` varchar(200) NOT NULL,
	`titleAr` varchar(200) NOT NULL DEFAULT '',
	`impact` varchar(12) NOT NULL,
	`status` varchar(16) NOT NULL DEFAULT 'INVESTIGATING',
	`components` longtext NOT NULL,
	`updates` longtext NOT NULL,
	`startedAt` datetime(3) NOT NULL,
	`resolvedAt` datetime(3),
	`createdById` varchar(32),
	`createdAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`updatedAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `status_incidents_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
ALTER TABLE `api_keys` ADD `expiresAt` datetime(3);--> statement-breakpoint
ALTER TABLE `api_keys` ADD `rotatedFromId` varchar(32);--> statement-breakpoint
ALTER TABLE `user_two_factor` ADD CONSTRAINT `user_two_factor_userId_users_id_fk` FOREIGN KEY (`userId`) REFERENCES `users`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `auth_sessions` ADD CONSTRAINT `auth_sessions_userId_users_id_fk` FOREIGN KEY (`userId`) REFERENCES `users`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `auth_sessions_user_idx` ON `auth_sessions` (`userId`,`revokedAt`);--> statement-breakpoint
CREATE INDEX `auth_sessions_device_idx` ON `auth_sessions` (`userId`,`deviceHash`);--> statement-breakpoint
CREATE INDEX `login_attempts_time_idx` ON `login_attempts` (`createdAt`);--> statement-breakpoint
CREATE INDEX `login_attempts_user_idx` ON `login_attempts` (`userId`,`createdAt`);--> statement-breakpoint
CREATE INDEX `login_locks_until_idx` ON `login_locks` (`lockedUntil`);--> statement-breakpoint
CREATE INDEX `backups_status_idx` ON `backups` (`status`,`startedAt`);--> statement-breakpoint
CREATE INDEX `backups_day_idx` ON `backups` (`kind`,`day`);--> statement-breakpoint
CREATE INDEX `error_events_status_idx` ON `error_events` (`status`,`lastSeenAt`);--> statement-breakpoint
CREATE INDEX `status_incidents_time_idx` ON `status_incidents` (`startedAt`);
