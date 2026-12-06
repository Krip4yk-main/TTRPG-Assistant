ALTER TABLE `games` MODIFY COLUMN `kind` enum('oneshot','campaign','module') NOT NULL;--> statement-breakpoint
ALTER TABLE `player_requests` MODIFY COLUMN `kind` enum('oneshot','campaign','module');