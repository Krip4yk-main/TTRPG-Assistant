-- Межі в заявках уже стертих акаунтів («Стерти назавжди» тепер прибирає їх сам). Умова — як
-- `isErased`: відновлювані зберігають дату народження чи нік. Повторний запуск нічого не змінює.
DELETE r FROM `application_constraint_responses` r
INNER JOIN `game_applications` a ON a.`id` = r.`application_id`
INNER JOIN `users` u ON u.`id` = a.`user_id`
WHERE u.`status` = 'deleted' AND u.`birth_date` IS NULL AND u.`deleted_nickname` IS NULL;--> statement-breakpoint
UPDATE `game_applications` a
INNER JOIN `users` u ON u.`id` = a.`user_id`
SET a.`constraints` = JSON_ARRAY(), a.`updated_at` = a.`updated_at`
WHERE u.`status` = 'deleted' AND u.`birth_date` IS NULL AND u.`deleted_nickname` IS NULL
  AND JSON_LENGTH(a.`constraints`) > 0;
