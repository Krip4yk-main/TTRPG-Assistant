CREATE TABLE `traffic_stats` (
	`day` date NOT NULL,
	`source` enum('tg','tg_inline','bot','ig','threads','tiktok','yt','fb','x','search','digest','announce','other','none') NOT NULL,
	`metric` enum('visit','signup','application','game','poll') NOT NULL,
	`n` int unsigned NOT NULL DEFAULT 0,
	CONSTRAINT `traffic_stats_day_source_metric_pk` PRIMARY KEY(`day`,`source`,`metric`)
);
