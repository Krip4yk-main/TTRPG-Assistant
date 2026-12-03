-- Нові системи каталогу (2026-12-03): лише з чітким правовласником; крити — там, де правило просте.
-- INSERT IGNORE за slug: повторний запуск і наявні системи не змінюються.
INSERT IGNORE INTO `game_systems` (`slug`, `name`, `default_genre_id`, `sort`, `is_active`, `dice_rules`, `publisher`, `publisher_url`)
SELECT 'pf1e', 'Pathfinder 1e', g.`id`, 150, 1, '{"mode":"single","sides":20,"crit":[20,20],"fail":[1,1]}', 'Paizo', 'https://paizo.com' FROM `genres` g WHERE g.`slug` = 'fantasy';
--> statement-breakpoint
INSERT IGNORE INTO `game_systems` (`slug`, `name`, `default_genre_id`, `sort`, `is_active`, `dice_rules`, `publisher`, `publisher_url`)
SELECT 'dnd35', 'D&D 3.5', g.`id`, 160, 1, '{"mode":"single","sides":20,"crit":[20,20],"fail":[1,1]}', 'Wizards of the Coast', 'https://dnd.wizards.com' FROM `genres` g WHERE g.`slug` = 'fantasy';
--> statement-breakpoint
INSERT IGNORE INTO `game_systems` (`slug`, `name`, `default_genre_id`, `sort`, `is_active`, `dice_rules`, `publisher`, `publisher_url`)
SELECT 'daggerheart', 'Daggerheart', g.`id`, 170, 1, '{"mode":"match","sides":12,"count":2}', 'Darrington Press', 'https://www.daggerheart.com' FROM `genres` g WHERE g.`slug` = 'fantasy';
--> statement-breakpoint
INSERT IGNORE INTO `game_systems` (`slug`, `name`, `default_genre_id`, `sort`, `is_active`, `dice_rules`, `publisher`, `publisher_url`)
SELECT 'shadowdark', 'Shadowdark RPG', g.`id`, 180, 1, '{"mode":"single","sides":20,"crit":[20,20],"fail":[1,1]}', 'The Arcane Library', 'https://www.thearcanelibrary.com' FROM `genres` g WHERE g.`slug` = 'fantasy';
--> statement-breakpoint
INSERT IGNORE INTO `game_systems` (`slug`, `name`, `default_genre_id`, `sort`, `is_active`, `dice_rules`, `publisher`, `publisher_url`)
SELECT 'dcc', 'Dungeon Crawl Classics', g.`id`, 190, 1, '{"mode":"single","sides":20,"crit":[20,20],"fail":[1,1]}', 'Goodman Games', 'https://goodman-games.com' FROM `genres` g WHERE g.`slug` = 'fantasy';
--> statement-breakpoint
INSERT IGNORE INTO `game_systems` (`slug`, `name`, `default_genre_id`, `sort`, `is_active`, `dice_rules`, `publisher`, `publisher_url`)
SELECT 'ose', 'Old-School Essentials', g.`id`, 200, 1, NULL, 'Necrotic Gnome', 'https://necroticgnome.com' FROM `genres` g WHERE g.`slug` = 'fantasy';
--> statement-breakpoint
INSERT IGNORE INTO `game_systems` (`slug`, `name`, `default_genre_id`, `sort`, `is_active`, `dice_rules`, `publisher`, `publisher_url`)
SELECT '13th-age', '13th Age', g.`id`, 210, 1, '{"mode":"single","sides":20,"crit":[20,20],"fail":[1,1]}', 'Pelgrane Press', 'https://pelgranepress.com' FROM `genres` g WHERE g.`slug` = 'fantasy';
--> statement-breakpoint
INSERT IGNORE INTO `game_systems` (`slug`, `name`, `default_genre_id`, `sort`, `is_active`, `dice_rules`, `publisher`, `publisher_url`)
SELECT 'dragonbane', 'Dragonbane', g.`id`, 220, 1, '{"mode":"single","sides":20,"crit":[1,1],"fail":[20,20]}', 'Free League Publishing', 'https://freeleaguepublishing.com' FROM `genres` g WHERE g.`slug` = 'fantasy';
--> statement-breakpoint
INSERT IGNORE INTO `game_systems` (`slug`, `name`, `default_genre_id`, `sort`, `is_active`, `dice_rules`, `publisher`, `publisher_url`)
SELECT 'forbidden-lands', 'Forbidden Lands', g.`id`, 230, 1, NULL, 'Free League Publishing', 'https://freeleaguepublishing.com' FROM `genres` g WHERE g.`slug` = 'fantasy';
--> statement-breakpoint
INSERT IGNORE INTO `game_systems` (`slug`, `name`, `default_genre_id`, `sort`, `is_active`, `dice_rules`, `publisher`, `publisher_url`)
SELECT 'one-ring-2e', 'The One Ring 2e', g.`id`, 240, 1, NULL, 'Free League Publishing (за ліцензією Middle-earth Enterprises)', 'https://freeleaguepublishing.com' FROM `genres` g WHERE g.`slug` = 'fantasy';
--> statement-breakpoint
INSERT IGNORE INTO `game_systems` (`slug`, `name`, `default_genre_id`, `sort`, `is_active`, `dice_rules`, `publisher`, `publisher_url`)
SELECT 'runequest', 'RuneQuest: Roleplaying in Glorantha', g.`id`, 250, 1, NULL, 'Chaosium', 'https://www.chaosium.com' FROM `genres` g WHERE g.`slug` = 'fantasy';
--> statement-breakpoint
INSERT IGNORE INTO `game_systems` (`slug`, `name`, `default_genre_id`, `sort`, `is_active`, `dice_rules`, `publisher`, `publisher_url`)
SELECT 'dungeon-world', 'Dungeon World', g.`id`, 260, 1, NULL, 'Sage Kobold Productions', 'https://www.dungeon-world.com' FROM `genres` g WHERE g.`slug` = 'fantasy';
--> statement-breakpoint
INSERT IGNORE INTO `game_systems` (`slug`, `name`, `default_genre_id`, `sort`, `is_active`, `dice_rules`, `publisher`, `publisher_url`)
SELECT 'ironsworn', 'Ironsworn / Starforged', g.`id`, 270, 1, NULL, 'Tomkin Press', 'https://tomkinpress.com' FROM `genres` g WHERE g.`slug` = 'fantasy';
--> statement-breakpoint
INSERT IGNORE INTO `game_systems` (`slug`, `name`, `default_genre_id`, `sort`, `is_active`, `dice_rules`, `publisher`, `publisher_url`)
SELECT 'fabula-ultima', 'Fabula Ultima', g.`id`, 280, 1, NULL, 'Need Games', 'https://www.needgames.it' FROM `genres` g WHERE g.`slug` = 'fantasy';
--> statement-breakpoint
INSERT IGNORE INTO `game_systems` (`slug`, `name`, `default_genre_id`, `sort`, `is_active`, `dice_rules`, `publisher`, `publisher_url`)
SELECT 'cairn', 'Cairn', g.`id`, 290, 1, NULL, 'Yochai Gal', 'https://cairnrpg.com' FROM `genres` g WHERE g.`slug` = 'fantasy';
--> statement-breakpoint
INSERT IGNORE INTO `game_systems` (`slug`, `name`, `default_genre_id`, `sort`, `is_active`, `dice_rules`, `publisher`, `publisher_url`)
SELECT 'cypher', 'Cypher System / Numenera', g.`id`, 300, 1, '{"mode":"single","sides":20,"crit":[19,20],"fail":[1,1]}', 'Monte Cook Games', 'https://www.montecookgames.com' FROM `genres` g WHERE g.`slug` = 'fantasy';
--> statement-breakpoint
INSERT IGNORE INTO `game_systems` (`slug`, `name`, `default_genre_id`, `sort`, `is_active`, `dice_rules`, `publisher`, `publisher_url`)
SELECT 'avatar-legends', 'Avatar Legends', g.`id`, 310, 1, NULL, 'Magpie Games (за ліцензією Paramount)', 'https://magpiegames.com' FROM `genres` g WHERE g.`slug` = 'fantasy';
--> statement-breakpoint
INSERT IGNORE INTO `game_systems` (`slug`, `name`, `default_genre_id`, `sort`, `is_active`, `dice_rules`, `publisher`, `publisher_url`)
SELECT 'pirate-borg', 'Pirate Borg', g.`id`, 320, 1, '{"mode":"single","sides":20,"crit":[20,20],"fail":[1,1]}', 'Limithron', 'https://www.limithron.com' FROM `genres` g WHERE g.`slug` = 'fantasy';
--> statement-breakpoint
INSERT IGNORE INTO `game_systems` (`slug`, `name`, `default_genre_id`, `sort`, `is_active`, `dice_rules`, `publisher`, `publisher_url`)
SELECT 'mork-borg', 'Mörk Borg', g.`id`, 330, 1, '{"mode":"single","sides":20,"crit":[20,20],"fail":[1,1]}', 'Ockult Örtmästare Games, Stockholm Kartell', 'https://morkborg.com' FROM `genres` g WHERE g.`slug` = 'dark-fantasy';
--> statement-breakpoint
INSERT IGNORE INTO `game_systems` (`slug`, `name`, `default_genre_id`, `sort`, `is_active`, `dice_rules`, `publisher`, `publisher_url`)
SELECT 'symbaroum', 'Symbaroum', g.`id`, 340, 1, '{"mode":"single","sides":20,"crit":[1,1],"fail":[20,20]}', 'Free League Publishing', 'https://freeleaguepublishing.com' FROM `genres` g WHERE g.`slug` = 'dark-fantasy';
--> statement-breakpoint
INSERT IGNORE INTO `game_systems` (`slug`, `name`, `default_genre_id`, `sort`, `is_active`, `dice_rules`, `publisher`, `publisher_url`)
SELECT 'delta-green', 'Delta Green', g.`id`, 350, 1, NULL, 'Arc Dream Publishing', 'https://www.delta-green.com' FROM `genres` g WHERE g.`slug` = 'horror';
--> statement-breakpoint
INSERT IGNORE INTO `game_systems` (`slug`, `name`, `default_genre_id`, `sort`, `is_active`, `dice_rules`, `publisher`, `publisher_url`)
SELECT 'werewolf-w5', 'Werewolf: The Apocalypse 5e', g.`id`, 360, 1, '{"mode":"pool","sides":10,"critMax":2,"failHalfOnes":false}', 'Paradox Interactive (World of Darkness)', 'https://www.worldofdarkness.com' FROM `genres` g WHERE g.`slug` = 'horror';
--> statement-breakpoint
INSERT IGNORE INTO `game_systems` (`slug`, `name`, `default_genre_id`, `sort`, `is_active`, `dice_rules`, `publisher`, `publisher_url`)
SELECT 'hunter-h5', 'Hunter: The Reckoning 5e', g.`id`, 370, 1, '{"mode":"pool","sides":10,"critMax":2,"failHalfOnes":false}', 'Paradox Interactive (World of Darkness)', 'https://www.worldofdarkness.com' FROM `genres` g WHERE g.`slug` = 'horror';
--> statement-breakpoint
INSERT IGNORE INTO `game_systems` (`slug`, `name`, `default_genre_id`, `sort`, `is_active`, `dice_rules`, `publisher`, `publisher_url`)
SELECT 'vaesen', 'Vaesen', g.`id`, 380, 1, NULL, 'Free League Publishing', 'https://freeleaguepublishing.com' FROM `genres` g WHERE g.`slug` = 'horror';
--> statement-breakpoint
INSERT IGNORE INTO `game_systems` (`slug`, `name`, `default_genre_id`, `sort`, `is_active`, `dice_rules`, `publisher`, `publisher_url`)
SELECT 'kult', 'Kult: Divinity Lost', g.`id`, 390, 1, NULL, 'Helmgast', 'https://helmgast.se' FROM `genres` g WHERE g.`slug` = 'horror';
--> statement-breakpoint
INSERT IGNORE INTO `game_systems` (`slug`, `name`, `default_genre_id`, `sort`, `is_active`, `dice_rules`, `publisher`, `publisher_url`)
SELECT 'motw', 'Monster of the Week', g.`id`, 400, 1, NULL, 'Evil Hat Productions', 'https://evilhat.com' FROM `genres` g WHERE g.`slug` = 'horror';
--> statement-breakpoint
INSERT IGNORE INTO `game_systems` (`slug`, `name`, `default_genre_id`, `sort`, `is_active`, `dice_rules`, `publisher`, `publisher_url`)
SELECT 'kids-on-bikes', 'Kids on Bikes', g.`id`, 410, 1, NULL, 'Hunters Entertainment', 'https://www.huntersentertainment.com' FROM `genres` g WHERE g.`slug` = 'horror';
--> statement-breakpoint
INSERT IGNORE INTO `game_systems` (`slug`, `name`, `default_genre_id`, `sort`, `is_active`, `dice_rules`, `publisher`, `publisher_url`)
SELECT 'starfinder2e', 'Starfinder 2e', g.`id`, 420, 1, '{"mode":"single","sides":20,"crit":[20,20],"fail":[1,1]}', 'Paizo', 'https://paizo.com' FROM `genres` g WHERE g.`slug` = 'scifi';
--> statement-breakpoint
INSERT IGNORE INTO `game_systems` (`slug`, `name`, `default_genre_id`, `sort`, `is_active`, `dice_rules`, `publisher`, `publisher_url`)
SELECT 'alien-rpg', 'Alien RPG', g.`id`, 430, 1, NULL, 'Free League Publishing (за ліцензією 20th Century Studios)', 'https://freeleaguepublishing.com' FROM `genres` g WHERE g.`slug` = 'scifi';
--> statement-breakpoint
INSERT IGNORE INTO `game_systems` (`slug`, `name`, `default_genre_id`, `sort`, `is_active`, `dice_rules`, `publisher`, `publisher_url`)
SELECT 'star-trek-adventures', 'Star Trek Adventures 2e', g.`id`, 440, 1, NULL, 'Modiphius Entertainment (за ліцензією Paramount)', 'https://modiphius.net' FROM `genres` g WHERE g.`slug` = 'scifi';
--> statement-breakpoint
INSERT IGNORE INTO `game_systems` (`slug`, `name`, `default_genre_id`, `sort`, `is_active`, `dice_rules`, `publisher`, `publisher_url`)
SELECT 'dune-2d20', 'Dune: Adventures in the Imperium', g.`id`, 450, 1, NULL, 'Modiphius Entertainment (за ліцензією Legendary)', 'https://modiphius.net' FROM `genres` g WHERE g.`slug` = 'scifi';
--> statement-breakpoint
INSERT IGNORE INTO `game_systems` (`slug`, `name`, `default_genre_id`, `sort`, `is_active`, `dice_rules`, `publisher`, `publisher_url`)
SELECT 'traveller', 'Traveller', g.`id`, 460, 1, NULL, 'Mongoose Publishing', 'https://www.mongoosepublishing.com' FROM `genres` g WHERE g.`slug` = 'scifi';
--> statement-breakpoint
INSERT IGNORE INTO `game_systems` (`slug`, `name`, `default_genre_id`, `sort`, `is_active`, `dice_rules`, `publisher`, `publisher_url`)
SELECT 'lancer', 'Lancer', g.`id`, 470, 1, NULL, 'Massif Press', 'https://massifpress.com' FROM `genres` g WHERE g.`slug` = 'scifi';
--> statement-breakpoint
INSERT IGNORE INTO `game_systems` (`slug`, `name`, `default_genre_id`, `sort`, `is_active`, `dice_rules`, `publisher`, `publisher_url`)
SELECT 'swn', 'Stars Without Number', g.`id`, 480, 1, NULL, 'Sine Nomine Publishing', 'https://www.sinenominepublishing.com' FROM `genres` g WHERE g.`slug` = 'scifi';
--> statement-breakpoint
INSERT IGNORE INTO `game_systems` (`slug`, `name`, `default_genre_id`, `sort`, `is_active`, `dice_rules`, `publisher`, `publisher_url`)
SELECT 'star-wars-ffg', 'Star Wars Roleplaying (FFG / Edge)', g.`id`, 490, 1, NULL, 'Edge Studio (за ліцензією Lucasfilm)', 'https://www.edge-studio.net' FROM `genres` g WHERE g.`slug` = 'scifi';
--> statement-breakpoint
INSERT IGNORE INTO `game_systems` (`slug`, `name`, `default_genre_id`, `sort`, `is_active`, `dice_rules`, `publisher`, `publisher_url`)
SELECT 'scum-villainy', 'Scum and Villainy', g.`id`, 500, 1, '{"mode":"pool","sides":6,"critMax":2,"failHalfOnes":false}', 'Evil Hat Productions', 'https://evilhat.com' FROM `genres` g WHERE g.`slug` = 'scifi';
--> statement-breakpoint
INSERT IGNORE INTO `game_systems` (`slug`, `name`, `default_genre_id`, `sort`, `is_active`, `dice_rules`, `publisher`, `publisher_url`)
SELECT 'wrath-glory', 'Warhammer 40,000: Wrath & Glory', g.`id`, 510, 1, NULL, 'Cubicle 7 (за ліцензією Games Workshop)', 'https://cubicle7games.com' FROM `genres` g WHERE g.`slug` = 'scifi';
--> statement-breakpoint
INSERT IGNORE INTO `game_systems` (`slug`, `name`, `default_genre_id`, `sort`, `is_active`, `dice_rules`, `publisher`, `publisher_url`)
SELECT 'cyberpunk-2020', 'Cyberpunk 2020', g.`id`, 520, 1, '{"mode":"single","sides":10,"crit":[10,10],"fail":[1,1]}', 'R. Talsorian Games', 'https://rtalsoriangames.com' FROM `genres` g WHERE g.`slug` = 'cyberpunk';
--> statement-breakpoint
INSERT IGNORE INTO `game_systems` (`slug`, `name`, `default_genre_id`, `sort`, `is_active`, `dice_rules`, `publisher`, `publisher_url`)
SELECT 'fallout-2d20', 'Fallout: The Roleplaying Game', g.`id`, 530, 1, NULL, 'Modiphius Entertainment (за ліцензією Bethesda Softworks)', 'https://modiphius.net' FROM `genres` g WHERE g.`slug` = 'postapoc';
--> statement-breakpoint
INSERT IGNORE INTO `game_systems` (`slug`, `name`, `default_genre_id`, `sort`, `is_active`, `dice_rules`, `publisher`, `publisher_url`)
SELECT 'twilight-2000', 'Twilight: 2000', g.`id`, 540, 1, NULL, 'Free League Publishing', 'https://freeleaguepublishing.com' FROM `genres` g WHERE g.`slug` = 'postapoc';
--> statement-breakpoint
INSERT IGNORE INTO `game_systems` (`slug`, `name`, `default_genre_id`, `sort`, `is_active`, `dice_rules`, `publisher`, `publisher_url`)
SELECT 'mutant-year-zero', 'Mutant: Year Zero', g.`id`, 550, 1, NULL, 'Free League Publishing', 'https://freeleaguepublishing.com' FROM `genres` g WHERE g.`slug` = 'postapoc';
--> statement-breakpoint
INSERT IGNORE INTO `game_systems` (`slug`, `name`, `default_genre_id`, `sort`, `is_active`, `dice_rules`, `publisher`, `publisher_url`)
SELECT 'apocalypse-world', 'Apocalypse World', g.`id`, 560, 1, NULL, 'Lumpley Games', 'https://lumpley.games' FROM `genres` g WHERE g.`slug` = 'postapoc';
--> statement-breakpoint
INSERT IGNORE INTO `game_systems` (`slug`, `name`, `default_genre_id`, `sort`, `is_active`, `dice_rules`, `publisher`, `publisher_url`)
SELECT 'mutants-masterminds', 'Mutants & Masterminds 3e', g.`id`, 570, 1, '{"mode":"single","sides":20,"crit":[20,20],"fail":null}', 'Green Ronin Publishing', 'https://greenronin.com' FROM `genres` g WHERE g.`slug` = 'superhero';
--> statement-breakpoint
INSERT IGNORE INTO `game_systems` (`slug`, `name`, `default_genre_id`, `sort`, `is_active`, `dice_rules`, `publisher`, `publisher_url`)
SELECT 'masks', 'Masks: A New Generation', g.`id`, 580, 1, NULL, 'Magpie Games', 'https://magpiegames.com' FROM `genres` g WHERE g.`slug` = 'superhero';
--> statement-breakpoint
INSERT IGNORE INTO `game_systems` (`slug`, `name`, `default_genre_id`, `sort`, `is_active`, `dice_rules`, `publisher`, `publisher_url`)
SELECT 'paranoia', 'Paranoia', g.`id`, 590, 1, NULL, 'Mongoose Publishing', 'https://www.mongoosepublishing.com' FROM `genres` g WHERE g.`slug` = 'comedy';
