ALTER TABLE `games` ADD `ui_theme` varchar(32);--> statement-breakpoint
ALTER TABLE `users` ADD `ui_share_design` boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE `users` ADD `ui_others_design` boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE `users` ADD `ui_suggest_game_design` boolean DEFAULT true NOT NULL;