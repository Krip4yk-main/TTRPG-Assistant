CREATE TABLE `availability_busy_slots` (
	`user_id` bigint unsigned NOT NULL,
	`weekday` tinyint NOT NULL,
	`start_min` smallint NOT NULL,
	`end_min` smallint NOT NULL,
	CONSTRAINT `availability_busy_slots_user_id_weekday_start_min_pk` PRIMARY KEY(`user_id`,`weekday`,`start_min`)
);
--> statement-breakpoint
ALTER TABLE `availability_busy_slots` ADD CONSTRAINT `availability_busy_slots_user_id_users_id_fk` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE cascade ON UPDATE no action;