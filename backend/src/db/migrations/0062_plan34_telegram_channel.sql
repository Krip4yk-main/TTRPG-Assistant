CREATE TABLE `channel_posts` (
	`game_id` bigint unsigned NOT NULL,
	`chat_id` varchar(64),
	`message_id` bigint,
	`state` enum('pending','posted','removing','removed','failed') NOT NULL DEFAULT 'removed',
	`dirty` boolean NOT NULL DEFAULT false,
	`content_hash` char(64),
	`base_hash` char(64),
	`last_action` enum('send','edit','delete'),
	`attempts` int NOT NULL DEFAULT 0,
	`next_try_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`locked_until` datetime(3),
	`last_error` varchar(255),
	`posted_at` datetime(3),
	`edited_at` datetime(3),
	`checked_at` datetime(3),
	`updated_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `channel_posts_game_id` PRIMARY KEY(`game_id`)
);
--> statement-breakpoint
ALTER TABLE `games` ADD `show_in_channel` boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `channel_posts` ADD CONSTRAINT `channel_posts_game_id_games_id_fk` FOREIGN KEY (`game_id`) REFERENCES `games`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `channel_posts_dirty_next_try_at_idx` ON `channel_posts` (`dirty`,`next_try_at`);--> statement-breakpoint
CREATE INDEX `channel_posts_checked_at_idx` ON `channel_posts` (`checked_at`);--> statement-breakpoint
CREATE INDEX `games_show_in_channel_status_idx` ON `games` (`show_in_channel`,`status`);