CREATE TABLE `external_games` (
	`id` bigint unsigned AUTO_INCREMENT NOT NULL,
	`partner_id` bigint unsigned NOT NULL,
	`ext_id` varchar(64) NOT NULL,
	`url` varchar(512) NOT NULL,
	`title` varchar(120) NOT NULL,
	`system_name` varchar(80),
	`system_id` bigint unsigned,
	`format` enum('online','offline') NOT NULL,
	`city` varchar(80),
	`platform` varchar(60),
	`starts_at` datetime,
	`seats_free` smallint unsigned NOT NULL,
	`seats_total` smallint unsigned NOT NULL,
	`language` enum('uk','en') NOT NULL,
	`age_rating` enum('none','16+','18+','21+') NOT NULL,
	`price_uah` int unsigned,
	`gm_name` varchar(40),
	`description` varchar(300),
	`text_blocked` boolean NOT NULL DEFAULT false,
	`hidden` boolean NOT NULL DEFAULT false,
	`fetched_at` datetime(3) NOT NULL,
	CONSTRAINT `external_games_id` PRIMARY KEY(`id`),
	CONSTRAINT `external_games_partner_ext_uq` UNIQUE(`partner_id`,`ext_id`)
);
--> statement-breakpoint
CREATE TABLE `partner_feed_stats` (
	`partner_id` bigint unsigned NOT NULL,
	`day` date NOT NULL,
	`clicks` int unsigned NOT NULL DEFAULT 0,
	`pulls` int unsigned NOT NULL DEFAULT 0,
	CONSTRAINT `partner_feed_stats_partner_id_day_pk` PRIMARY KEY(`partner_id`,`day`)
);
--> statement-breakpoint
CREATE TABLE `partner_feeds` (
	`partner_id` bigint unsigned NOT NULL,
	`export_key` varchar(32),
	`export_enabled` boolean NOT NULL DEFAULT false,
	`import_url` varchar(512),
	`import_enabled` boolean NOT NULL DEFAULT false,
	`last_pull_at` datetime(3),
	`last_error` enum('invalid_url','blocked_address','dns_failed','connect_failed','timeout','redirect','too_large','http_gone','http_status','bad_content','bad_format'),
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`updated_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `partner_feeds_partner_id` PRIMARY KEY(`partner_id`),
	CONSTRAINT `partner_feeds_export_key_uq` UNIQUE(`export_key`)
);
--> statement-breakpoint
ALTER TABLE `games` ADD `show_on_partners` boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `external_games` ADD CONSTRAINT `external_games_partner_id_partners_id_fk` FOREIGN KEY (`partner_id`) REFERENCES `partners`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `external_games` ADD CONSTRAINT `external_games_system_id_game_systems_id_fk` FOREIGN KEY (`system_id`) REFERENCES `game_systems`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `partner_feed_stats` ADD CONSTRAINT `partner_feed_stats_partner_id_partners_id_fk` FOREIGN KEY (`partner_id`) REFERENCES `partners`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `partner_feeds` ADD CONSTRAINT `partner_feeds_partner_id_partners_id_fk` FOREIGN KEY (`partner_id`) REFERENCES `partners`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `external_games_starts_idx` ON `external_games` (`starts_at`);