CREATE TABLE `club_event_signups` (
	`table_id` bigint unsigned NOT NULL,
	`date` date NOT NULL,
	`user_id` bigint unsigned NOT NULL,
	`status` enum('signed','queued') NOT NULL,
	`came` boolean,
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `club_event_signups_table_id_date_user_id_pk` PRIMARY KEY(`table_id`,`date`,`user_id`)
);
--> statement-breakpoint
CREATE TABLE `club_event_tables` (
	`id` bigint unsigned AUTO_INCREMENT NOT NULL,
	`event_id` bigint unsigned NOT NULL,
	`gm_user_id` bigint unsigned NOT NULL,
	`title` varchar(120) NOT NULL,
	`system_id` bigint unsigned,
	`seats` int unsigned NOT NULL,
	`note` varchar(300) NOT NULL DEFAULT '',
	CONSTRAINT `club_event_tables_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `club_events` (
	`id` bigint unsigned AUTO_INCREMENT NOT NULL,
	`partner_id` bigint unsigned NOT NULL,
	`title` varchar(120) NOT NULL,
	`description` varchar(1000) NOT NULL DEFAULT '',
	`place` varchar(200) NOT NULL DEFAULT '',
	`start_time` varchar(5) NOT NULL,
	`duration_minutes` int unsigned NOT NULL,
	`repeat` enum('once','weekly') NOT NULL,
	`weekdays` json NOT NULL,
	`interval_weeks` int unsigned NOT NULL DEFAULT 1,
	`starts_on` date NOT NULL,
	`ends_on` date,
	`skips` json NOT NULL,
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`updated_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `club_events_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
ALTER TABLE `club_event_signups` ADD CONSTRAINT `club_event_signups_table_id_club_event_tables_id_fk` FOREIGN KEY (`table_id`) REFERENCES `club_event_tables`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `club_event_signups` ADD CONSTRAINT `club_event_signups_user_id_users_id_fk` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `club_event_tables` ADD CONSTRAINT `club_event_tables_event_id_club_events_id_fk` FOREIGN KEY (`event_id`) REFERENCES `club_events`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `club_event_tables` ADD CONSTRAINT `club_event_tables_gm_user_id_users_id_fk` FOREIGN KEY (`gm_user_id`) REFERENCES `users`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `club_event_tables` ADD CONSTRAINT `club_event_tables_system_id_game_systems_id_fk` FOREIGN KEY (`system_id`) REFERENCES `game_systems`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `club_events` ADD CONSTRAINT `club_events_partner_id_partners_id_fk` FOREIGN KEY (`partner_id`) REFERENCES `partners`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `club_event_signups_user_idx` ON `club_event_signups` (`user_id`);--> statement-breakpoint
CREATE INDEX `club_event_tables_event_idx` ON `club_event_tables` (`event_id`);--> statement-breakpoint
CREATE INDEX `club_events_partner_idx` ON `club_events` (`partner_id`);