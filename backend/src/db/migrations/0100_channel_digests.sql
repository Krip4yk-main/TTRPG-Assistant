CREATE TABLE `channel_digests` (
	`week` date NOT NULL,
	`state` enum('pending','posted','failed') NOT NULL DEFAULT 'pending',
	`chat_id` varchar(64),
	`message_id` bigint,
	`attempts` int NOT NULL DEFAULT 0,
	`next_try_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	`locked_until` datetime(3),
	`last_error` varchar(255),
	`posted_at` datetime(3),
	`created_at` datetime(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
	CONSTRAINT `channel_digests_week` PRIMARY KEY(`week`)
);
