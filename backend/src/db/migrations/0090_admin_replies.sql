ALTER TABLE `complaints` ADD `reply` varchar(2000);--> statement-breakpoint
ALTER TABLE `complaints` ADD `replied_at` datetime(3);--> statement-breakpoint
ALTER TABLE `tester_reports` ADD `reply` varchar(2000);--> statement-breakpoint
ALTER TABLE `tester_reports` ADD `replied_at` datetime(3);