CREATE TABLE `partner_item_clicks` (
	`item_id` bigint unsigned NOT NULL,
	`day` date NOT NULL,
	`clicks` int unsigned NOT NULL DEFAULT 0,
	CONSTRAINT `partner_item_clicks_item_id_day_pk` PRIMARY KEY(`item_id`,`day`)
);
--> statement-breakpoint
CREATE TABLE `partner_item_systems` (
	`item_id` bigint unsigned NOT NULL,
	`system_id` bigint unsigned NOT NULL,
	CONSTRAINT `partner_item_systems_item_id_system_id_pk` PRIMARY KEY(`item_id`,`system_id`)
);
--> statement-breakpoint
CREATE TABLE `partner_items` (
	`id` bigint unsigned AUTO_INCREMENT NOT NULL,
	`partner_id` bigint unsigned NOT NULL,
	`name` varchar(120) NOT NULL,
	`kind` enum('rulebook','dice','set','other') NOT NULL,
	`url` varchar(512) NOT NULL,
	`in_stock` boolean NOT NULL DEFAULT true,
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`updated_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `partner_items_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
ALTER TABLE `games` ADD `shop_kit_hidden` boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `partner_item_clicks` ADD CONSTRAINT `partner_item_clicks_item_id_partner_items_id_fk` FOREIGN KEY (`item_id`) REFERENCES `partner_items`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `partner_item_systems` ADD CONSTRAINT `partner_item_systems_item_id_partner_items_id_fk` FOREIGN KEY (`item_id`) REFERENCES `partner_items`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `partner_item_systems` ADD CONSTRAINT `partner_item_systems_system_id_game_systems_id_fk` FOREIGN KEY (`system_id`) REFERENCES `game_systems`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `partner_items` ADD CONSTRAINT `partner_items_partner_id_partners_id_fk` FOREIGN KEY (`partner_id`) REFERENCES `partners`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `partner_item_systems_system_idx` ON `partner_item_systems` (`system_id`);--> statement-breakpoint
CREATE INDEX `partner_items_partner_idx` ON `partner_items` (`partner_id`);