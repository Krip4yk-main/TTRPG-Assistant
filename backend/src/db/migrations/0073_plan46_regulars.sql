ALTER TABLE `published_ratings` ADD `regulars` boolean DEFAULT false NOT NULL;--> statement-breakpoint
-- Наявні зрізи майстрів: та сама межа, що в коді (одиниць від 10, 90 % — від людей із двома й більше іграми).
UPDATE `published_ratings` p
JOIN (
	SELECT u.`ratee_id` AS `user_id`, SUM(u.`n`) AS `total`, SUM(IF(u.`n` >= 2, u.`n`, 0)) AS `regular`
	FROM (
		SELECT r.`ratee_id`, r.`rater_id`, COUNT(DISTINCT r.`game_id`) AS `n`
		FROM `ratings` r
		JOIN `published_ratings` pr ON pr.`user_id` = r.`ratee_id` AND pr.`role` = 'gm' AND r.`id` <= pr.`last_rating_id`
		WHERE r.`role` = 'gm' AND r.`declined` = 0 AND r.`moderated` <> 'cancelled'
		GROUP BY r.`ratee_id`, r.`rater_id`
	) u
	GROUP BY u.`ratee_id`
) s ON s.`user_id` = p.`user_id`
SET p.`regulars` = 1
WHERE p.`role` = 'gm' AND p.`overall` IS NOT NULL AND s.`total` >= 10 AND s.`regular` >= s.`total` * 0.9;
