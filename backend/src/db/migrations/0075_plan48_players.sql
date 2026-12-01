CREATE TABLE `game_invites` (
	`game_id` bigint unsigned NOT NULL,
	`user_id` bigint unsigned NOT NULL,
	`status` enum('pending','accepted','declined') NOT NULL DEFAULT 'pending',
	`created_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
	`decided_at` datetime,
	CONSTRAINT `game_invites_game_id_user_id_pk` PRIMARY KEY(`game_id`,`user_id`)
);
--> statement-breakpoint
CREATE TABLE `player_requests` (
	`user_id` bigint unsigned NOT NULL,
	`system_ids` json NOT NULL,
	`genre_ids` json NOT NULL,
	`format` enum('online','offline'),
	`city` varchar(80),
	`kind` enum('oneshot','campaign'),
	`language` enum('uk','en'),
	`free_only` boolean NOT NULL DEFAULT false,
	`about` varchar(500) NOT NULL DEFAULT '',
	`paused` boolean NOT NULL DEFAULT false,
	`expires_at` datetime NOT NULL,
	`created_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
	`updated_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
	CONSTRAINT `player_requests_user_id` PRIMARY KEY(`user_id`)
);
--> statement-breakpoint
ALTER TABLE `game_applications` ADD `invited` boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `users` ADD `recap_year` int;--> statement-breakpoint
ALTER TABLE `game_invites` ADD CONSTRAINT `game_invites_game_id_games_id_fk` FOREIGN KEY (`game_id`) REFERENCES `games`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `game_invites` ADD CONSTRAINT `game_invites_user_id_users_id_fk` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `player_requests` ADD CONSTRAINT `player_requests_user_id_users_id_fk` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `game_invites_user_id_idx` ON `game_invites` (`user_id`);--> statement-breakpoint
CREATE INDEX `player_requests_expires_at_idx` ON `player_requests` (`expires_at`);