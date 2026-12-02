CREATE TABLE `dice_alerts` (
	`game_id` bigint unsigned NOT NULL,
	`alerted_at` datetime NOT NULL,
	CONSTRAINT `dice_alerts_game_id` PRIMARY KEY(`game_id`)
);
--> statement-breakpoint
CREATE TABLE `user_dice_stats` (
	`user_id` bigint unsigned NOT NULL,
	`first_at` datetime NOT NULL,
	`counted` int NOT NULL DEFAULT 0,
	`sides_mask` int NOT NULL DEFAULT 0,
	`bag_at` datetime,
	`hundred_at` datetime,
	`crit_at` datetime,
	`fail_at` datetime,
	`odds_at` datetime,
	CONSTRAINT `user_dice_stats_user_id` PRIMARY KEY(`user_id`)
);
--> statement-breakpoint
ALTER TABLE `game_systems` ADD `dice_rules` json;--> statement-breakpoint
ALTER TABLE `game_rolls` ADD `hidden` boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `game_rolls` ADD `outcome` enum('crit','fail');--> statement-breakpoint
ALTER TABLE `dice_alerts` ADD CONSTRAINT `dice_alerts_game_id_games_id_fk` FOREIGN KEY (`game_id`) REFERENCES `games`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `user_dice_stats` ADD CONSTRAINT `user_dice_stats_user_id_users_id_fk` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
UPDATE `game_systems` SET `dice_rules` = '{"mode":"single","sides":20,"crit":[20,20],"fail":[1,1]}' WHERE `slug` IN ('dnd5e-2014','dnd5e-2024','pf2e');--> statement-breakpoint
UPDATE `game_systems` SET `dice_rules` = '{"mode":"single","sides":100,"crit":[1,1],"fail":[100,100]}' WHERE `slug` = 'coc7e';--> statement-breakpoint
UPDATE `game_systems` SET `dice_rules` = '{"mode":"single","sides":10,"crit":[10,10],"fail":[1,1]}' WHERE `slug` = 'cyberpunk-red';--> statement-breakpoint
UPDATE `game_systems` SET `dice_rules` = '{"mode":"single","sides":100,"crit":[1,5],"fail":[96,100]}' WHERE `slug` = 'wfrp4e';--> statement-breakpoint
UPDATE `game_systems` SET `dice_rules` = '{"mode":"sum","sides":6,"count":3,"crit":[3,4],"fail":[17,18]}' WHERE `slug` = 'gurps';--> statement-breakpoint
UPDATE `game_systems` SET `dice_rules` = '{"mode":"pool","sides":10,"critMax":2,"failHalfOnes":false}' WHERE `slug` = 'vtm-v5';--> statement-breakpoint
UPDATE `game_systems` SET `dice_rules` = '{"mode":"pool","sides":6,"critMax":2,"failHalfOnes":false}' WHERE `slug` = 'blades';--> statement-breakpoint
UPDATE `game_systems` SET `dice_rules` = '{"mode":"pool","sides":6,"critMax":null,"failHalfOnes":true}' WHERE `slug` = 'shadowrun6e';
