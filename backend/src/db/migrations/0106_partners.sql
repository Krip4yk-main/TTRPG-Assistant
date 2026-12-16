CREATE TABLE `partners` (
	`id` bigint unsigned AUTO_INCREMENT NOT NULL,
	`name` varchar(80) NOT NULL,
	`kind` enum('club','venue','shop','publisher','event','other') NOT NULL,
	`city` varchar(80),
	`description` varchar(300) NOT NULL DEFAULT '',
	`logo_url` varchar(512),
	`website_url` varchar(512),
	`contact` varchar(300) NOT NULL DEFAULT '',
	`note` varchar(2000) NOT NULL DEFAULT '',
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`updated_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `partners_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `partnerships` (
	`id` bigint unsigned AUTO_INCREMENT NOT NULL,
	`partner_id` bigint unsigned NOT NULL,
	`type` varchar(32) NOT NULL,
	`status` enum('draft','active','paused','ended') NOT NULL DEFAULT 'draft',
	`starts_on` date NOT NULL,
	`ends_on` date,
	`terms` varchar(2000) NOT NULL DEFAULT '',
	`ending_notified_at` datetime(3),
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`updated_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `partnerships_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
ALTER TABLE `partnerships` ADD CONSTRAINT `partnerships_partner_id_partners_id_fk` FOREIGN KEY (`partner_id`) REFERENCES `partners`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `partnerships_partner_idx` ON `partnerships` (`partner_id`);--> statement-breakpoint
CREATE INDEX `partnerships_status_type_idx` ON `partnerships` (`status`,`type`);