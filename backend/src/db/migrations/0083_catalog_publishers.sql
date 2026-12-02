ALTER TABLE `game_systems` ADD `publisher` varchar(120);--> statement-breakpoint
ALTER TABLE `game_systems` ADD `publisher_url` varchar(255);--> statement-breakpoint
UPDATE `game_systems` SET `publisher` = 'Wizards of the Coast', `publisher_url` = 'https://dnd.wizards.com' WHERE `slug` IN ('dnd5e-2014','dnd5e-2024');--> statement-breakpoint
UPDATE `game_systems` SET `publisher` = 'Paizo', `publisher_url` = 'https://paizo.com' WHERE `slug` = 'pf2e';--> statement-breakpoint
UPDATE `game_systems` SET `publisher` = 'Chaosium', `publisher_url` = 'https://www.chaosium.com' WHERE `slug` = 'coc7e';--> statement-breakpoint
UPDATE `game_systems` SET `publisher` = 'Paradox Interactive (World of Darkness)', `publisher_url` = 'https://www.worldofdarkness.com' WHERE `slug` = 'vtm-v5';--> statement-breakpoint
UPDATE `game_systems` SET `publisher` = 'R. Talsorian Games', `publisher_url` = 'https://rtalsoriangames.com' WHERE `slug` = 'cyberpunk-red';--> statement-breakpoint
UPDATE `game_systems` SET `publisher` = 'Catalyst Game Labs', `publisher_url` = 'https://www.catalystgamelabs.com' WHERE `slug` = 'shadowrun6e';--> statement-breakpoint
UPDATE `game_systems` SET `publisher` = 'Cubicle 7 (за ліцензією Games Workshop)', `publisher_url` = 'https://cubicle7games.com' WHERE `slug` = 'wfrp4e';--> statement-breakpoint
UPDATE `game_systems` SET `publisher` = 'Evil Hat Productions', `publisher_url` = 'https://evilhat.com' WHERE `slug` IN ('blades','fate');--> statement-breakpoint
UPDATE `game_systems` SET `publisher` = 'Pinnacle Entertainment Group', `publisher_url` = 'https://peginc.com' WHERE `slug` = 'savage-worlds';--> statement-breakpoint
UPDATE `game_systems` SET `publisher` = 'Steve Jackson Games', `publisher_url` = 'https://www.sjgames.com/gurps' WHERE `slug` = 'gurps';--> statement-breakpoint
UPDATE `game_systems` SET `publisher` = 'Tuesday Knight Games', `publisher_url` = 'https://www.tuesdayknightgames.com' WHERE `slug` = 'mothership';--> statement-breakpoint
UPDATE `game_systems` SET `publisher` = 'Фанатський проєкт; The Elder Scrolls — ZeniMax Media / Bethesda Softworks' WHERE `slug` = 'uesrpg';
