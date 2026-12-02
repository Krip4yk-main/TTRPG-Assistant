CREATE TABLE `availability_days` (
	`user_id` bigint unsigned NOT NULL,
	`date` char(10) NOT NULL,
	`slots` json NOT NULL,
	`busy_slots` json NOT NULL,
	CONSTRAINT `availability_days_user_id_date_pk` PRIMARY KEY(`user_id`,`date`)
);
--> statement-breakpoint
ALTER TABLE `availability_days` ADD CONSTRAINT `availability_days_user_id_users_id_fk` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE cascade ON UPDATE no action;