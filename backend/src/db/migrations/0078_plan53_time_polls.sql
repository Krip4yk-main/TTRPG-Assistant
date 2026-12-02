CREATE TABLE `time_poll_answers` (
	`id` bigint unsigned AUTO_INCREMENT NOT NULL,
	`poll_id` bigint unsigned NOT NULL,
	`name` varchar(32) NOT NULL,
	`edit_hash` char(64) NOT NULL,
	`cells` json NOT NULL,
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`updated_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `time_poll_answers_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `time_polls` (
	`id` bigint unsigned AUTO_INCREMENT NOT NULL,
	`token` char(16) NOT NULL,
	`admin_hash` char(64) NOT NULL,
	`title` varchar(80) NOT NULL,
	`timezone` varchar(64) NOT NULL,
	`start_date` date NOT NULL,
	`days` tinyint unsigned NOT NULL,
	`from_hour` tinyint unsigned NOT NULL,
	`to_hour` tinyint unsigned NOT NULL,
	`expires_at` datetime(3) NOT NULL,
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `time_polls_id` PRIMARY KEY(`id`),
	CONSTRAINT `time_polls_token_uq` UNIQUE(`token`)
);
--> statement-breakpoint
ALTER TABLE `time_poll_answers` ADD CONSTRAINT `time_poll_answers_poll_id_time_polls_id_fk` FOREIGN KEY (`poll_id`) REFERENCES `time_polls`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `time_poll_answers_poll_idx` ON `time_poll_answers` (`poll_id`);--> statement-breakpoint
CREATE INDEX `time_polls_expires_idx` ON `time_polls` (`expires_at`);