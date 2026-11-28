CREATE TABLE `sponsors` (
	`id` bigint unsigned AUTO_INCREMENT NOT NULL,
	`name` varchar(80) NOT NULL,
	`description` varchar(300) NOT NULL,
	`logo_url` varchar(512) NOT NULL,
	`website_url` varchar(512),
	`sort` int unsigned NOT NULL DEFAULT 0,
	`status` enum('draft','published') NOT NULL DEFAULT 'draft',
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`updated_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `sponsors_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
CREATE INDEX `sponsors_status_sort_idx` ON `sponsors` (`status`,`sort`,`id`);