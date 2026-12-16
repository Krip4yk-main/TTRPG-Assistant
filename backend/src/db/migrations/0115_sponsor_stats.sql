CREATE TABLE `partner_sponsor_stats` (
	`partner_id` bigint unsigned NOT NULL,
	`day` date NOT NULL,
	`views` int unsigned NOT NULL DEFAULT 0,
	`clicks` int unsigned NOT NULL DEFAULT 0,
	CONSTRAINT `partner_sponsor_stats_partner_id_day_pk` PRIMARY KEY(`partner_id`,`day`)
);
--> statement-breakpoint
ALTER TABLE `partner_sponsor_stats` ADD CONSTRAINT `partner_sponsor_stats_partner_id_partners_id_fk` FOREIGN KEY (`partner_id`) REFERENCES `partners`(`id`) ON DELETE cascade ON UPDATE no action;