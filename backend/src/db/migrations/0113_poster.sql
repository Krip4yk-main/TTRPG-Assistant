CREATE TABLE `partner_events` (
	`id` bigint unsigned AUTO_INCREMENT NOT NULL,
	`partner_id` bigint unsigned NOT NULL,
	`title` varchar(120) NOT NULL,
	`description` varchar(1000) NOT NULL DEFAULT '',
	`date` date NOT NULL,
	`start_time` varchar(5) NOT NULL,
	`place` varchar(200) NOT NULL DEFAULT '',
	`url` varchar(500),
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `partner_events_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `poster_posts` (
	`week` date NOT NULL,
	`state` enum('pending','posted','failed') NOT NULL DEFAULT 'pending',
	`chat_id` varchar(64),
	`message_id` bigint,
	`attempts` int NOT NULL DEFAULT 0,
	`next_try_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`locked_until` datetime(3),
	`last_error` varchar(255),
	`approved_by` bigint unsigned,
	`posted_at` datetime(3),
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `poster_posts_week` PRIMARY KEY(`week`)
);
--> statement-breakpoint
ALTER TABLE `partner_events` ADD CONSTRAINT `partner_events_partner_id_partners_id_fk` FOREIGN KEY (`partner_id`) REFERENCES `partners`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `partner_events_partner_date_idx` ON `partner_events` (`partner_id`,`date`);--> statement-breakpoint
CREATE INDEX `partner_events_date_idx` ON `partner_events` (`date`);