CREATE TABLE `market_studies` (
	`id` varchar(32) NOT NULL,
	`name` varchar(160) NOT NULL,
	`sourceFileName` varchar(255) NOT NULL,
	`periodStart` date,
	`periodEnd` date,
	`orderCount` int NOT NULL DEFAULT 0,
	`status` varchar(20) NOT NULL DEFAULT 'READY',
	`summary` longtext NOT NULL,
	`createdById` varchar(32),
	`createdAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`updatedAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `market_studies_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `market_launch_tasks` (
	`id` varchar(32) NOT NULL,
	`studyId` varchar(32) NOT NULL,
	`phase` varchar(20) NOT NULL,
	`title` varchar(200) NOT NULL,
	`detail` text,
	`templateKey` varchar(60),
	`templateParams` longtext,
	`ownerRole` varchar(40),
	`dueDate` date,
	`status` varchar(10) NOT NULL DEFAULT 'TODO',
	`sort` int NOT NULL DEFAULT 0,
	`updatedById` varchar(32),
	`createdAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`updatedAt` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `market_launch_tasks_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
ALTER TABLE `market_studies` ADD CONSTRAINT `market_studies_createdById_users_id_fk` FOREIGN KEY (`createdById`) REFERENCES `users`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `market_launch_tasks` ADD CONSTRAINT `market_launch_tasks_studyId_market_studies_id_fk` FOREIGN KEY (`studyId`) REFERENCES `market_studies`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `market_launch_tasks` ADD CONSTRAINT `market_launch_tasks_updatedById_users_id_fk` FOREIGN KEY (`updatedById`) REFERENCES `users`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `mstudy_created_idx` ON `market_studies` (`createdAt`);--> statement-breakpoint
CREATE INDEX `mtask_study_idx` ON `market_launch_tasks` (`studyId`,`phase`,`sort`);
