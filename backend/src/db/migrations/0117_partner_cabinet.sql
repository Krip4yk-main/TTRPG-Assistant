CREATE TABLE `partner_members` (
	`partner_id` bigint unsigned NOT NULL,
	`user_id` bigint unsigned NOT NULL,
	`can_edit_profile` boolean NOT NULL DEFAULT false,
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `partner_members_partner_id_user_id_pk` PRIMARY KEY(`partner_id`,`user_id`)
);
--> statement-breakpoint
ALTER TABLE `partners` ADD `verified_at` datetime(3);--> statement-breakpoint
ALTER TABLE `partner_members` ADD CONSTRAINT `partner_members_partner_id_partners_id_fk` FOREIGN KEY (`partner_id`) REFERENCES `partners`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `partner_members` ADD CONSTRAINT `partner_members_user_id_users_id_fk` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `partner_members_user_idx` ON `partner_members` (`user_id`);