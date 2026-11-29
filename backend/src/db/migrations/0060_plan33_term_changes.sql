CREATE TABLE `game_term_changes` (
	`game_id` bigint unsigned NOT NULL,
	`baseline` json NOT NULL,
	`field_changed_at` json NOT NULL,
	`first_changed_at` datetime(3) NOT NULL,
	`due_at` datetime(3) NOT NULL,
	CONSTRAINT `game_term_changes_game_id` PRIMARY KEY(`game_id`)
);
--> statement-breakpoint
ALTER TABLE `game_term_changes` ADD CONSTRAINT `game_term_changes_game_id_games_id_fk` FOREIGN KEY (`game_id`) REFERENCES `games`(`id`) ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX `game_term_changes_due_at_idx` ON `game_term_changes` (`due_at`);