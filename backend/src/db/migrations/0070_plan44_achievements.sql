CREATE TABLE `achievement_settings` (
	`user_id` bigint unsigned NOT NULL,
	`visible` boolean NOT NULL DEFAULT true,
	`pins` json NOT NULL DEFAULT (json_array()),
	`frame` varchar(40),
	CONSTRAINT `achievement_settings_user_id` PRIMARY KEY(`user_id`)
);
--> statement-breakpoint
CREATE TABLE `user_achievements` (
	`user_id` bigint unsigned NOT NULL,
	`achievement_key` varchar(40) NOT NULL,
	`earned_at` datetime NOT NULL,
	`created_at` datetime NOT NULL DEFAULT CURRENT_TIMESTAMP,
	`revoked_at` datetime,
	CONSTRAINT `user_achievements_user_id_achievement_key_pk` PRIMARY KEY(`user_id`,`achievement_key`)
);
--> statement-breakpoint
ALTER TABLE `notifications` MODIFY COLUMN `category` enum('applications','members','sessions','reminders','games','ratings','moderation','schedule','discovery','achievements') NOT NULL;--> statement-breakpoint
ALTER TABLE `achievement_settings` ADD CONSTRAINT `achievement_settings_user_id_users_id_fk` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `user_achievements` ADD CONSTRAINT `user_achievements_user_id_users_id_fk` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `user_achievements_key_idx` ON `user_achievements` (`achievement_key`);