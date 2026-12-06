ALTER TABLE `games` ADD `sessions_estimate` enum('short','medium','long','open');--> statement-breakpoint
ALTER TABLE `games` ADD `play_styles` json DEFAULT (json_array()) NOT NULL;