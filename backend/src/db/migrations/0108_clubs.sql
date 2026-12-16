CREATE TABLE `club_gms` (
	`partner_id` bigint unsigned NOT NULL,
	`user_id` bigint unsigned NOT NULL,
	`status` enum('invited','accepted','declined') NOT NULL,
	`invited_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`responded_at` datetime(3),
	CONSTRAINT `club_gms_partner_id_user_id_pk` PRIMARY KEY(`partner_id`,`user_id`)
);
--> statement-breakpoint
CREATE TABLE `game_clubs` (
	`game_id` bigint unsigned NOT NULL,
	`partner_id` bigint unsigned NOT NULL,
	`main` boolean NOT NULL DEFAULT false,
	CONSTRAINT `game_clubs_game_id_partner_id_pk` PRIMARY KEY(`game_id`,`partner_id`)
);
--> statement-breakpoint
ALTER TABLE `partners` ADD `owner_user_id` bigint unsigned;--> statement-breakpoint
ALTER TABLE `club_gms` ADD CONSTRAINT `club_gms_partner_id_partners_id_fk` FOREIGN KEY (`partner_id`) REFERENCES `partners`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `club_gms` ADD CONSTRAINT `club_gms_user_id_users_id_fk` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `game_clubs` ADD CONSTRAINT `game_clubs_game_id_games_id_fk` FOREIGN KEY (`game_id`) REFERENCES `games`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `game_clubs` ADD CONSTRAINT `game_clubs_partner_id_partners_id_fk` FOREIGN KEY (`partner_id`) REFERENCES `partners`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `club_gms_user_idx` ON `club_gms` (`user_id`);--> statement-breakpoint
CREATE INDEX `game_clubs_partner_idx` ON `game_clubs` (`partner_id`);--> statement-breakpoint
ALTER TABLE `partners` ADD CONSTRAINT `partners_owner_user_id_users_id_fk` FOREIGN KEY (`owner_user_id`) REFERENCES `users`(`id`) ON DELETE set null ON UPDATE no action;