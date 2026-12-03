-- Фанатські (неофіційні) системи (2026-12-03): правовласник — власник світу, посилання лише на нього;
-- на авторів систем не посилаємося. Повторний запуск нічого не змінює.
UPDATE `game_systems` SET `is_fan` = 1 WHERE `slug` = 'uesrpg';
--> statement-breakpoint
UPDATE `game_systems` SET `publisher` = 'ZeniMax Media / Bethesda Softworks (The Elder Scrolls)', `publisher_url` = 'https://bethesda.net' WHERE `slug` = 'uesrpg' AND `publisher_url` IS NULL;
--> statement-breakpoint
INSERT IGNORE INTO `game_systems` (`slug`, `name`, `default_genre_id`, `sort`, `is_active`, `dice_rules`, `publisher`, `publisher_url`, `is_fan`)
SELECT 'sw5e', 'Star Wars 5e (SW5e)', g.`id`, 600, 1, '{"mode":"single","sides":20,"crit":[20,20],"fail":[1,1]}', 'Lucasfilm (Star Wars)', 'https://www.lucasfilm.com', 1 FROM `genres` g WHERE g.`slug` = 'scifi';
--> statement-breakpoint
INSERT IGNORE INTO `game_systems` (`slug`, `name`, `default_genre_id`, `sort`, `is_active`, `dice_rules`, `publisher`, `publisher_url`, `is_fan`)
SELECT 'halo-mythic', 'Halo: Mythic', g.`id`, 610, 1, NULL, 'Microsoft (Halo)', 'https://www.halowaypoint.com', 1 FROM `genres` g WHERE g.`slug` = 'scifi';
--> statement-breakpoint
INSERT IGNORE INTO `game_systems` (`slug`, `name`, `default_genre_id`, `sort`, `is_active`, `dice_rules`, `publisher`, `publisher_url`, `is_fan`)
SELECT 'naruto-5e', 'Naruto 5e', g.`id`, 620, 1, '{"mode":"single","sides":20,"crit":[20,20],"fail":[1,1]}', 'Масаші Кішімото / Shueisha (Naruto)', 'https://www.shueisha.co.jp', 1 FROM `genres` g WHERE g.`slug` = 'fantasy';
