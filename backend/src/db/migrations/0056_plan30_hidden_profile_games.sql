CREATE TABLE `hidden_profile_games` (
	`user_id` bigint unsigned NOT NULL,
	`game_id` bigint unsigned NOT NULL,
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `hidden_profile_games_user_id_game_id_pk` PRIMARY KEY(`user_id`,`game_id`)
);
--> statement-breakpoint
ALTER TABLE `hidden_profile_games` ADD CONSTRAINT `hidden_profile_games_user_id_users_id_fk` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `hidden_profile_games` ADD CONSTRAINT `hidden_profile_games_game_id_games_id_fk` FOREIGN KEY (`game_id`) REFERENCES `games`(`id`) ON DELETE cascade ON UPDATE no action;