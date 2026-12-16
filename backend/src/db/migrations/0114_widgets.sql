CREATE TABLE `partner_widget_views` (
	`partner_id` bigint unsigned NOT NULL,
	`day` date NOT NULL,
	`views` int unsigned NOT NULL DEFAULT 0,
	CONSTRAINT `partner_widget_views_partner_id_day_pk` PRIMARY KEY(`partner_id`,`day`)
);
--> statement-breakpoint
CREATE TABLE `partner_widgets` (
	`partner_id` bigint unsigned NOT NULL,
	`widget_key` varchar(32) NOT NULL,
	`theme` enum('light','dark') NOT NULL DEFAULT 'light',
	`accent` varchar(7) NOT NULL DEFAULT '#7a4b2a',
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`updated_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `partner_widgets_partner_id` PRIMARY KEY(`partner_id`),
	CONSTRAINT `partner_widgets_key_uq` UNIQUE(`widget_key`)
);
--> statement-breakpoint
ALTER TABLE `partner_widget_views` ADD CONSTRAINT `partner_widget_views_partner_id_partners_id_fk` FOREIGN KEY (`partner_id`) REFERENCES `partners`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE `partner_widgets` ADD CONSTRAINT `partner_widgets_partner_id_partners_id_fk` FOREIGN KEY (`partner_id`) REFERENCES `partners`(`id`) ON DELETE cascade ON UPDATE no action;