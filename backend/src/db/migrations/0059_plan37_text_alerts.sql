CREATE TABLE `text_alerts` (
	`id` bigint unsigned AUTO_INCREMENT NOT NULL,
	`user_id` bigint unsigned,
	`source` enum('nickname','profile','game','rating') NOT NULL,
	`entity_id` bigint unsigned NOT NULL,
	`field` varchar(32) NOT NULL,
	`text` text NOT NULL,
	`text_hash` char(64) NOT NULL,
	`reasons` json NOT NULL,
	`user_false_at` datetime(3),
	`admin_state` enum('open','false_alarm','handled') NOT NULL DEFAULT 'open',
	`admin_by` bigint unsigned,
	`admin_at` datetime(3),
	`superseded_at` datetime(3),
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `text_alerts_id` PRIMARY KEY(`id`),
	CONSTRAINT `text_alerts_text_uq` UNIQUE(`source`,`entity_id`,`field`,`text_hash`)
);
--> statement-breakpoint
ALTER TABLE `text_alerts` ADD CONSTRAINT `text_alerts_user_id_users_id_fk` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `text_alerts` ADD CONSTRAINT `text_alerts_admin_by_users_id_fk` FOREIGN KEY (`admin_by`) REFERENCES `users`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `text_alerts_state_id_idx` ON `text_alerts` (`admin_state`,`id`);--> statement-breakpoint
CREATE INDEX `text_alerts_user_id_idx` ON `text_alerts` (`user_id`);