CREATE TABLE `convention_rooms` (
	`id` bigint unsigned AUTO_INCREMENT NOT NULL,
	`convention_id` bigint unsigned NOT NULL,
	`name` varchar(80) NOT NULL,
	CONSTRAINT `convention_rooms_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `convention_signups` (
	`id` bigint unsigned AUTO_INCREMENT NOT NULL,
	`slot_id` bigint unsigned NOT NULL,
	`convention_id` bigint unsigned NOT NULL,
	`user_id` bigint unsigned NOT NULL,
	`status` enum('signed','queued') NOT NULL,
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `convention_signups_id` PRIMARY KEY(`id`),
	CONSTRAINT `convention_signups_slot_user_uq` UNIQUE(`slot_id`,`user_id`)
);
--> statement-breakpoint
CREATE TABLE `convention_slots` (
	`id` bigint unsigned AUTO_INCREMENT NOT NULL,
	`convention_id` bigint unsigned NOT NULL,
	`room_id` bigint unsigned NOT NULL,
	`day` date NOT NULL,
	`start_time` varchar(5) NOT NULL,
	`end_time` varchar(5) NOT NULL,
	`title` varchar(120) NOT NULL,
	`gm_user_id` bigint unsigned,
	`seats` int unsigned NOT NULL,
	`note` varchar(300) NOT NULL DEFAULT '',
	CONSTRAINT `convention_slots_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE TABLE `conventions` (
	`id` bigint unsigned AUTO_INCREMENT NOT NULL,
	`partner_id` bigint unsigned NOT NULL,
	`title` varchar(120) NOT NULL,
	`description` varchar(2000) NOT NULL DEFAULT '',
	`city` varchar(80) NOT NULL DEFAULT '',
	`address` varchar(200) NOT NULL DEFAULT '',
	`starts_on` date NOT NULL,
	`ends_on` date NOT NULL,
	`signup_until` datetime(3),
	`max_signups` int unsigned,
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`updated_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `conventions_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
ALTER TABLE `convention_rooms` ADD CONSTRAINT `convention_rooms_convention_id_conventions_id_fk` FOREIGN KEY (`convention_id`) REFERENCES `conventions`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `convention_signups` ADD CONSTRAINT `convention_signups_slot_id_convention_slots_id_fk` FOREIGN KEY (`slot_id`) REFERENCES `convention_slots`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `convention_signups` ADD CONSTRAINT `convention_signups_convention_id_conventions_id_fk` FOREIGN KEY (`convention_id`) REFERENCES `conventions`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `convention_signups` ADD CONSTRAINT `convention_signups_user_id_users_id_fk` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `convention_slots` ADD CONSTRAINT `convention_slots_convention_id_conventions_id_fk` FOREIGN KEY (`convention_id`) REFERENCES `conventions`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `convention_slots` ADD CONSTRAINT `convention_slots_room_id_convention_rooms_id_fk` FOREIGN KEY (`room_id`) REFERENCES `convention_rooms`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `convention_slots` ADD CONSTRAINT `convention_slots_gm_user_id_users_id_fk` FOREIGN KEY (`gm_user_id`) REFERENCES `users`(`id`) ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `conventions` ADD CONSTRAINT `conventions_partner_id_partners_id_fk` FOREIGN KEY (`partner_id`) REFERENCES `partners`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `convention_rooms_conv_idx` ON `convention_rooms` (`convention_id`);--> statement-breakpoint
CREATE INDEX `convention_signups_conv_user_idx` ON `convention_signups` (`convention_id`,`user_id`);--> statement-breakpoint
CREATE INDEX `convention_slots_conv_day_idx` ON `convention_slots` (`convention_id`,`day`);--> statement-breakpoint
CREATE INDEX `conventions_partner_idx` ON `conventions` (`partner_id`);--> statement-breakpoint
CREATE INDEX `conventions_ends_idx` ON `conventions` (`ends_on`);