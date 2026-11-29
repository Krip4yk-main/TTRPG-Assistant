ALTER TABLE `channel_posts` ADD `attempt_hash` char(64);--> statement-breakpoint
ALTER TABLE `channel_posts` ADD `day_posts` int DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `channel_posts` ADD `day_started_at` datetime(3);