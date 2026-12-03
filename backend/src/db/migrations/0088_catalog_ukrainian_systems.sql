-- Оригінальні українські системи (2026-12-03; перелік — блог ІНРІУМ, 01.04.2025): власні системи з
-- автором чи студією; посилання — на сторінку системи в автора. Крити невідомі. Повторний запуск нічого не змінює.
INSERT IGNORE INTO `game_systems` (`slug`, `name`, `default_genre_id`, `sort`, `is_active`, `dice_rules`, `publisher`, `publisher_url`, `is_fan`)
SELECT 'dyke-pole', 'Дике Поле', g.`id`, 700, 1, NULL, 'Колекція Українських Рольових Авантюр (KURA)', 'https://kura.co.ua', 0 FROM `genres` g WHERE g.`slug` = 'postapoc';
--> statement-breakpoint
INSERT IGNORE INTO `game_systems` (`slug`, `name`, `default_genre_id`, `sort`, `is_active`, `dice_rules`, `publisher`, `publisher_url`, `is_fan`)
SELECT 'yippee-ki-yay-2', 'Yippee Ki-Yay 2', g.`id`, 710, 1, NULL, 'M87* Games', 'https://m87games.com/products/yky-digital', 0 FROM `genres` g WHERE g.`slug` = 'comedy';
--> statement-breakpoint
INSERT IGNORE INTO `game_systems` (`slug`, `name`, `default_genre_id`, `sort`, `is_active`, `dice_rules`, `publisher`, `publisher_url`, `is_fan`)
SELECT 'kamehameha', 'Камехамеха!', g.`id`, 720, 1, NULL, 'M87* Games', 'https://m87games.com/products/kamehameha-print', 0 FROM `genres` g WHERE g.`slug` = 'comedy';
--> statement-breakpoint
INSERT IGNORE INTO `game_systems` (`slug`, `name`, `default_genre_id`, `sort`, `is_active`, `dice_rules`, `publisher`, `publisher_url`, `is_fan`)
SELECT 'projdysvit', 'Пройдисвіт', g.`id`, 730, 1, NULL, 'RPG Lab Gremlin', 'https://darkmentat.itch.io/projdysvit', 0 FROM `genres` g WHERE g.`slug` = 'fantasy';
--> statement-breakpoint
INSERT IGNORE INTO `game_systems` (`slug`, `name`, `default_genre_id`, `sort`, `is_active`, `dice_rules`, `publisher`, `publisher_url`, `is_fan`)
SELECT 'na-mezhi', 'На Межі', g.`id`, 740, 1, NULL, 'Максим Резніков', 'https://t.me/OnTheEdgeTRPG', 0 FROM `genres` g WHERE g.`slug` = 'fantasy';
--> statement-breakpoint
INSERT IGNORE INTO `game_systems` (`slug`, `name`, `default_genre_id`, `sort`, `is_active`, `dice_rules`, `publisher`, `publisher_url`, `is_fan`)
SELECT 'marevo', 'МАРЕВО', g.`id`, 750, 1, NULL, 'Печера Лилика', 'https://oleksa-ponomarenko.itch.io/marevo-nri', 0 FROM `genres` g WHERE g.`slug` = 'horror';
--> statement-breakpoint
INSERT IGNORE INTO `game_systems` (`slug`, `name`, `default_genre_id`, `sort`, `is_active`, `dice_rules`, `publisher`, `publisher_url`, `is_fan`)
SELECT 'velet', 'Велет', g.`id`, 760, 1, NULL, 'Печера Лилика', 'https://oleksa-ponomarenko.itch.io/velet-nri', 0 FROM `genres` g WHERE g.`slug` = 'scifi';
--> statement-breakpoint
INSERT IGNORE INTO `game_systems` (`slug`, `name`, `default_genre_id`, `sort`, `is_active`, `dice_rules`, `publisher`, `publisher_url`, `is_fan`)
SELECT 'navi', 'Нав’ї', g.`id`, 770, 1, NULL, 'Kazkar Mofy', 'https://kazkar-mofy.itch.io/navi', 0 FROM `genres` g WHERE g.`slug` = 'horror';
--> statement-breakpoint
INSERT IGNORE INTO `game_systems` (`slug`, `name`, `default_genre_id`, `sort`, `is_active`, `dice_rules`, `publisher`, `publisher_url`, `is_fan`)
SELECT 'floppy-world', 'Floppy World', g.`id`, 780, 1, NULL, 'Fungaloid Bastards', 'https://fungaloid-bastards.itch.io/floppy-world', 0 FROM `genres` g WHERE g.`slug` = 'fantasy';
--> statement-breakpoint
INSERT IGNORE INTO `game_systems` (`slug`, `name`, `default_genre_id`, `sort`, `is_active`, `dice_rules`, `publisher`, `publisher_url`, `is_fan`)
SELECT 'concrete-castles', 'Бетонні фортеці', g.`id`, 790, 1, NULL, 'Dense Forest Camp', 'https://dense-forest-camp.itch.io/concrete-castles', 0 FROM `genres` g WHERE g.`slug` = 'noir';
--> statement-breakpoint
INSERT IGNORE INTO `game_systems` (`slug`, `name`, `default_genre_id`, `sort`, `is_active`, `dice_rules`, `publisher`, `publisher_url`, `is_fan`)
SELECT 'space-cowboy', 'Космічний ковбой', g.`id`, 800, 1, NULL, 'Dense Forest Camp', 'https://dense-forest-camp.itch.io/space-cowboy-quick-ua', 0 FROM `genres` g WHERE g.`slug` = 'scifi';
--> statement-breakpoint
INSERT IGNORE INTO `game_systems` (`slug`, `name`, `default_genre_id`, `sort`, `is_active`, `dice_rules`, `publisher`, `publisher_url`, `is_fan`)
SELECT 'atlas-super8', 'Атлас', g.`id`, 810, 1, NULL, 'Super8', 'https://8super8.itch.io/atlasua', 0 FROM `genres` g WHERE g.`slug` = 'superhero';
--> statement-breakpoint
INSERT IGNORE INTO `game_systems` (`slug`, `name`, `default_genre_id`, `sort`, `is_active`, `dice_rules`, `publisher`, `publisher_url`, `is_fan`)
SELECT 'black-crane-curse', 'Прокляття чорного журавля', g.`id`, 820, 1, NULL, 'Super8', 'https://8super8.itch.io/blackcranecurse', 0 FROM `genres` g WHERE g.`slug` = 'fantasy';
--> statement-breakpoint
INSERT IGNORE INTO `game_systems` (`slug`, `name`, `default_genre_id`, `sort`, `is_active`, `dice_rules`, `publisher`, `publisher_url`, `is_fan`)
SELECT 'arcandia-shops', 'Чарівні лавки Аркандії', g.`id`, 830, 1, NULL, 'Теплі Настолки', 'https://warm-tabletops.itch.io/magic-shops-of-arcandia', 0 FROM `genres` g WHERE g.`slug` = 'fantasy';
--> statement-breakpoint
INSERT IGNORE INTO `game_systems` (`slug`, `name`, `default_genre_id`, `sort`, `is_active`, `dice_rules`, `publisher`, `publisher_url`, `is_fan`)
SELECT 'arheteryka-imago', 'Архетерика Імаго', g.`id`, 840, 1, NULL, 'The Imago Cult', 'https://www.drivethrurpg.com/en/product/459072/arheterika-shvidkiy-start', 0 FROM `genres` g WHERE g.`slug` = 'historical';
--> statement-breakpoint
INSERT IGNORE INTO `game_systems` (`slug`, `name`, `default_genre_id`, `sort`, `is_active`, `dice_rules`, `publisher`, `publisher_url`, `is_fan`)
SELECT 'ne-peremykaites', 'Не Перемикайтесь!', g.`id`, 850, 1, NULL, 'Олексій «Марчек» Марченко', 'https://www.drivethrurpg.com/en/product/464542/ne-peremikaytes', 0 FROM `genres` g WHERE g.`slug` = 'comedy';
