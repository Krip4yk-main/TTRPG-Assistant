CREATE TABLE `game_venues` (
	`game_id` bigint unsigned NOT NULL,
	`partner_id` bigint unsigned NOT NULL,
	`status` enum('requested','confirmed','declined') NOT NULL,
	`note` varchar(300) NOT NULL DEFAULT '',
	`answer` varchar(300) NOT NULL DEFAULT '',
	`requested_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`answered_at` datetime(3),
	CONSTRAINT `game_venues_game_id` PRIMARY KEY(`game_id`)
);
--> statement-breakpoint
CREATE TABLE `venues` (
	`partner_id` bigint unsigned NOT NULL,
	`address` varchar(200) NOT NULL,
	`hours` varchar(300) NOT NULL DEFAULT '',
	`conditions` varchar(1000) NOT NULL DEFAULT '',
	`tables_count` int unsigned NOT NULL DEFAULT 0,
	`data_updated_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `venues_partner_id` PRIMARY KEY(`partner_id`)
);
--> statement-breakpoint
ALTER TABLE `game_venues` ADD CONSTRAINT `game_venues_game_id_games_id_fk` FOREIGN KEY (`game_id`) REFERENCES `games`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `game_venues` ADD CONSTRAINT `game_venues_partner_id_partners_id_fk` FOREIGN KEY (`partner_id`) REFERENCES `partners`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `venues` ADD CONSTRAINT `venues_partner_id_partners_id_fk` FOREIGN KEY (`partner_id`) REFERENCES `partners`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `game_venues_partner_idx` ON `game_venues` (`partner_id`);