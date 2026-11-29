CREATE TABLE `saved_searches` (
	`id` bigint unsigned AUTO_INCREMENT NOT NULL,
	`user_id` bigint unsigned NOT NULL,
	`name` varchar(60) NOT NULL,
	`filters` json NOT NULL,
	`notify` boolean NOT NULL DEFAULT false,
	`seen_until` datetime(3) NOT NULL,
	`digested_at` datetime(3),
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `saved_searches_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
ALTER TABLE `notifications` MODIFY COLUMN `category` enum('applications','members','sessions','reminders','games','ratings','moderation','schedule','discovery') NOT NULL;--> statement-breakpoint
ALTER TABLE `saved_searches` ADD CONSTRAINT `saved_searches_user_id_users_id_fk` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `saved_searches_user_id_idx` ON `saved_searches` (`user_id`);--> statement-breakpoint
CREATE INDEX `saved_searches_notify_user_id_idx` ON `saved_searches` (`notify`,`user_id`);