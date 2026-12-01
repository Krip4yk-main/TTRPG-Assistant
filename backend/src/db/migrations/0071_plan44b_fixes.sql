ALTER TABLE `identity_tombstones` ADD CONSTRAINT `identity_tombstones_provider_hash_user_uq` UNIQUE(`provider`,`subject_hash`,`user_id`);--> statement-breakpoint
CREATE INDEX `game_sessions_status_updated_at_idx` ON `game_sessions` (`status`,`updated_at`);--> statement-breakpoint
ALTER TABLE `identity_tombstones` DROP INDEX `identity_tombstones_provider_hash_uq`;
