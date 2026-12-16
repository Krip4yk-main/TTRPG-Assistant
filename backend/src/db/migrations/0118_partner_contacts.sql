ALTER TABLE `partner_widgets` MODIFY COLUMN `theme` enum('light','dark','quest-board','night-city') NOT NULL DEFAULT 'quest-board';--> statement-breakpoint
UPDATE `partner_widgets` SET `theme` = IF(`theme` = 'dark', 'night-city', 'quest-board') WHERE `theme` IN ('light','dark');--> statement-breakpoint
ALTER TABLE `partner_widgets` MODIFY COLUMN `theme` enum('quest-board','night-city') NOT NULL DEFAULT 'quest-board';--> statement-breakpoint
ALTER TABLE `partners` ADD `contacts` varchar(300) DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE `club_event_signups` ADD `phone` varchar(32);--> statement-breakpoint
ALTER TABLE `game_venues` ADD `phone` varchar(32);