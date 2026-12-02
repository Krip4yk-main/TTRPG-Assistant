CREATE TABLE `game_rolls` (
	`id` bigint unsigned AUTO_INCREMENT NOT NULL,
	`game_id` bigint unsigned NOT NULL,
	`user_id` bigint unsigned NOT NULL,
	`expression` varchar(80) NOT NULL,
	`parts` json NOT NULL,
	`total` int NOT NULL,
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `game_rolls_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
ALTER TABLE `game_rolls` ADD CONSTRAINT `game_rolls_game_id_games_id_fk` FOREIGN KEY (`game_id`) REFERENCES `games`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `game_rolls` ADD CONSTRAINT `game_rolls_user_id_users_id_fk` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `game_rolls_game_idx` ON `game_rolls` (`game_id`,`id`);--> statement-breakpoint
CREATE INDEX `game_rolls_created_idx` ON `game_rolls` (`created_at`);