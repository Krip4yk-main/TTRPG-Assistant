CREATE TABLE `venue_quiet_windows` (
	`id` bigint unsigned AUTO_INCREMENT NOT NULL,
	`partner_id` bigint unsigned NOT NULL,
	`weekday` int unsigned NOT NULL,
	`start_min` int unsigned NOT NULL,
	`end_min` int unsigned NOT NULL,
	`offer` varchar(200) NOT NULL,
	`until` date,
	CONSTRAINT `venue_quiet_windows_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
ALTER TABLE `games` ADD `venue_offers_hidden` boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `venue_quiet_windows` ADD CONSTRAINT `venue_quiet_windows_partner_id_partners_id_fk` FOREIGN KEY (`partner_id`) REFERENCES `partners`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `venue_quiet_windows_partner_idx` ON `venue_quiet_windows` (`partner_id`);