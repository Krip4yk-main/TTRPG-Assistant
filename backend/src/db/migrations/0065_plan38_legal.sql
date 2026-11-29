CREATE TABLE `legal_acceptances` (
	`user_id` bigint unsigned NOT NULL,
	`doc` enum('terms','privacy','limits') NOT NULL,
	`version` varchar(16) NOT NULL,
	`accepted_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `legal_acceptances_user_id_doc_version_pk` PRIMARY KEY(`user_id`,`doc`,`version`)
);
--> statement-breakpoint
ALTER TABLE `legal_acceptances` ADD CONSTRAINT `legal_acceptances_user_id_users_id_fk` FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE cascade ON UPDATE no action;