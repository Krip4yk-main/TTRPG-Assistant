CREATE TABLE `game_takedowns` (
	`id` bigint unsigned AUTO_INCREMENT NOT NULL,
	`game_id` bigint unsigned NOT NULL,
	`part` enum('cover','description') NOT NULL,
	`value` text NOT NULL,
	`reason` varchar(2000) NOT NULL,
	`removed_by` bigint unsigned,
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`restored_at` datetime(3),
	`restored_by` bigint unsigned,
	CONSTRAINT `game_takedowns_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `guest_reports` (
	`id` bigint unsigned AUTO_INCREMENT NOT NULL,
	`reason` enum('copyright','minor_threat','inappropriate_content','privacy','other') NOT NULL,
	`page_url` varchar(512) NOT NULL,
	`message` varchar(2000) NOT NULL,
	`contact` varchar(255) NOT NULL,
	`status` enum('new','processed') NOT NULL DEFAULT 'new',
	`processed_by` bigint unsigned,
	`processed_at` datetime(3),
	`note` varchar(2000),
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `guest_reports_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
ALTER TABLE `legal_acceptances` MODIFY COLUMN `doc` enum('terms','privacy','limits','staff') NOT NULL;--> statement-breakpoint
ALTER TABLE `complaints` MODIFY COLUMN `reason` enum('scam','harassment','no_show','agreement_violation','inappropriate_content','other','minor_threat','copyright') NOT NULL;--> statement-breakpoint
ALTER TABLE `game_takedowns` ADD CONSTRAINT `game_takedowns_game_id_games_id_fk` FOREIGN KEY (`game_id`) REFERENCES `games`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `game_takedowns` ADD CONSTRAINT `game_takedowns_removed_by_users_id_fk` FOREIGN KEY (`removed_by`) REFERENCES `users`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `game_takedowns` ADD CONSTRAINT `game_takedowns_restored_by_users_id_fk` FOREIGN KEY (`restored_by`) REFERENCES `users`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `guest_reports` ADD CONSTRAINT `guest_reports_processed_by_users_id_fk` FOREIGN KEY (`processed_by`) REFERENCES `users`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `game_takedowns_game_idx` ON `game_takedowns` (`game_id`,`part`);--> statement-breakpoint
CREATE INDEX `guest_reports_status_id_idx` ON `guest_reports` (`status`,`id`);