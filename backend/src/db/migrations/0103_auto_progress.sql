ALTER TABLE `user_settings` ADD `game_auto_progress` boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE `games` ADD `auto_progress_since` datetime(3) DEFAULT CURRENT_TIMESTAMP(3);--> statement-breakpoint
ALTER TABLE `game_sessions` ADD `auto_done` boolean DEFAULT false NOT NULL;