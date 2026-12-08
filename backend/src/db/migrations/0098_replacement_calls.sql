CREATE TABLE `replacement_calls` (
	`id` bigint unsigned AUTO_INCREMENT NOT NULL,
	`session_id` bigint unsigned NOT NULL,
	`game_id` bigint unsigned NOT NULL,
	`called_by` bigint unsigned,
	`invited` int NOT NULL,
	`created_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
	CONSTRAINT `replacement_calls_id` PRIMARY KEY(`id`),
	CONSTRAINT `replacement_calls_session_uq` UNIQUE(`session_id`)
);
--> statement-breakpoint
CREATE TABLE `replacement_invites` (
	`id` bigint unsigned AUTO_INCREMENT NOT NULL,
	`call_id` bigint unsigned NOT NULL,
	`user_id` bigint unsigned NOT NULL,
	`status` enum('pending','applied','declined') NOT NULL DEFAULT 'pending',
	`created_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
	`decided_at` datetime,
	CONSTRAINT `replacement_invites_id` PRIMARY KEY(`id`),
	CONSTRAINT `replacement_invites_call_user_uq` UNIQUE(`call_id`,`user_id`)
);
--> statement-breakpoint
ALTER TABLE `game_applications` ADD `replacement` boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `replacement_calls` ADD CONSTRAINT `replacement_calls_session_id_game_sessions_id_fk` FOREIGN KEY (`session_id`) REFERENCES `game_sessions`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `replacement_calls` ADD CONSTRAINT `replacement_calls_game_id_games_id_fk` FOREIGN KEY (`game_id`) REFERENCES `games`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `replacement_calls` ADD CONSTRAINT `replacement_calls_called_by_users_id_fk` FOREIGN KEY (`called_by`) REFERENCES `users`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `replacement_invites` ADD CONSTRAINT `replacement_invites_call_id_replacement_calls_id_fk` FOREIGN KEY (`call_id`) REFERENCES `replacement_calls`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `replacement_invites` ADD CONSTRAINT `replacement_invites_user_id_users_id_fk` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `replacement_calls_game_idx` ON `replacement_calls` (`game_id`);--> statement-breakpoint
CREATE INDEX `replacement_invites_user_idx` ON `replacement_invites` (`user_id`);