/** Звичайні слова, персонажі й монстри НРІ, назви, ніки: жодної заборони й підозри. */

export const RPG = `
Aboleth Angel Deva Planetar Solar Ankheg Azer Banshee Basilisk Behir Beholder Blight Bugbear Bulette
Bullywug Cambion Carrion Centaur Chimera Chuul Cloaker Cockatrice Couatl Cyclops Darkmantle Deathknight
Demilich Demon Balor Barlgura Chasme Dretch Glabrezu Goristro Hezrou Marilith Nalfeshnee Quasit Vrock
Yochlol Devil Erinyes Imp Lemure Pitfiend Displacer Djinni Doppelganger Dracolich Dragon Wyrmling
Drider Dryad Duergar Elemental Elf Drow Empyrean Ettercap Ettin Faerie Flumph Fomorian Fungi Galeb
Gargoyle Genie Efreeti Marid Dao Ghost Ghoul Ghast Giant Gibbering Githyanki Githzerai Gnoll Gnome
Goblin Golem Gorgon Grell Grick Griffon Grimlock Hag Harpy Hellhound Helmed Hippogriff Hobgoblin Homunculus
Hydra Intellect Devourer Invisible Jackalwere Kenku Kobold Kraken Kuotoa Lamia Lich Lizardfolk Lycanthrope
Magmin Manticore Medusa Mephit Merfolk Merrow Mimic Mindflayer Illithid Minotaur Modron Mummy Myconid Naga
Nightmare Nothic Ogre Oni Orc Otyugh Owlbear Pegasus Peryton Piercer Pixie Pseudodragon Purpleworm Rakshasa
Remorhaz Revenant Roc Roper Rustmonster Sahuagin Salamander Satyr Scarecrow Shadow Shambling Shield
Skeleton Slaad Spectator Specter Sphinx Sprite Stirge Succubus Incubus Tarrasque Thrikreen Treant Troglodyte
Troll Umberhulk Unicorn Vampire Strahd Wight Wisp Wraith Wyvern Xorn Yeti Yuanti Yugoloth Zombie
Barbarian Bard Cleric Druid Fighter Monk Paladin Ranger Rogue Sorcerer Warlock Wizard Artificer
Bladesinger Hexblade Swashbuckler Assassin Arcane Trickster Thief Champion Cavalier Samurai Evoker
Necromancer Illusionist Abjurer Conjurer Diviner Enchanter Transmuter Chronurgist Graviturgist Alchemist
Artillerist Battlesmith Berserker Totem Zealot Ancestral Storm Herald Beast Wild Magic Lore Valor
Glamour Whispers Swords Creation Eloquence Spirits Arcana Death Forge Grave Knowledge Life Light Nature
Order Peace Tempest Trickery Twilight War Moon Spores Stars Wildfire Dreams Shepherd Land Fireball
Magicmissile Eldritch Blast Healingword Counterspell Polymorph Wish Meteorswarm Disintegrate Shapechange
Teleport Forcecage Banishment Dimensiondoor Haste Invisibility Mistystep Thunderwave Shatter Silence
Bahamut Tiamat Vecna Lolth Corellon Moradin Gruumsh Pelor Raven Queen Asmodeus Orcus Demogorgon
Grazzt Zuggtmoy Juiblex Baphomet Yeenoghu Mystra Selune Shar Helm Torm Tyr Bane Bhaal Myrkul Cyric
Kelemvor Lathander Tymora Umberlee Silvanus Mielikki Chauntea Auril Talos Waukeen Oghma Deneir Ilmater
Elminster Drizzt Bruenor Cattibrie Wulfgar Regis Guenhwyvar Jarlaxle Artemis Entreri Volo Mordenkainen
Tasha Xanathar Bigby Tenser Melf Otiluke Leomund Evard Nystul Rary Drawmij Iggwilv Acererak Szass Tam
Raistlin Caramon Tanis Tasslehoff Goldmoon Sturm Laurana Kitiara Takhisis Paladine Fizban Soth Minsc Boo
Jaheira Viconia Imoen Irenicus Sarevok Astarion Shadowheart Gale Laezel Wyll Karlach Halsin Minthara
Withers Gortash Orin Ketheric Raphael Durge Tav Cthulhu Nyarlathotep Azathoth Hastur Dagon Shoggoth
Yogsothoth Shubniggurath Tsathoggua Byakhee Deepone Miskatonic Arkham Innsmouth Dunwich Necronomicon
Malkavian Brujah Toreador Ventrue Tremere Nosferatu Gangrel Tzimisce Lasombra Giovanni Setite Ravnos
Assamite Camarilla Sabbat Anarch Kindred Garou Glasswalker Getoffenris Bonegnawer Silverfang Netrunner
Rockerboy Solo Nomad Fixer Techie Medtech Exec Lawman Arasaka Militech Nightcity Shadowrun Decker
Rigger Spellslinger Starfinder Pathfinder Golarion Absalom Cheliax Taldor Varisia Korvosa Magnimar
Sandpoint Absalon Kingmaker Ravnica Azorius Boros Dimir Golgari Gruul Izzet Orzhov Rakdos Selesnya
Simic Eberron Sharn Warforged Kalashtar Changeling Shifter Dragonmarked Cannith Deneith Faerun
Waterdeep Neverwinter Baldursgate Candlekeep Menzoberranzan Icewinddale Calimshan Amn Tethyr Thay Rashemen
Cormyr Sembia Greyhawk Dragonlance Krynn Ravenloft Barovia Spelljammer Planescape Sigil Darksun Athas
Mystara Blackmoor Warhammer Khorne Tzeentch Nurgle Slaanesh Skaven Ogryn Necron Tyranid Aeldari Drukhari
Tau Custodes Primarch Horus Sanguinius Guilliman Vulkan Corax Perturabo Mortarion Magnus Fulgrim Angron
Lorgar Alpharius Dorn Russ Leman Ferrus Manus Curze Lion Commissar Cadian Krieg Catachan Vostroyan
Dungeonmaster Gamemaster Homebrew Saveagainst Initiative Critfail Natural20 Nat20 Nat1 D20 Rollwith
Аболет Анкег Банші Василіск Бехолдер Споглядач Багбір Кентавр Химера Циклоп Демон Диявол Джин Дракон
Драколіч Дрідер Дріада Ельф Дроу Ефрит Феєрія Гаргулья Привид Упир Велетень Гітіанкі Гнол Гном Гоблін
Голем Горгона Грифон Гарпія Гідра Кобольд Кракен Ламія Ліч Мантикора Медуза Мімік Мінотавр Мумія Нага
Огр Орк Совемедвідь Пегас Піксі Ракшаса Ревенант Саламандра Сатир Скелет Сфінкс Суккуб Інкуб Тараск
Тролль Єдиноріг Вампір Віверна Єті Зомбі Варвар Бард Жрець Друїд Боєць Монах Паладин Слідопит Пройдисвіт
Чародій Чорнокнижник Чаклун Артифікатор Некромант Ілюзіоніст Заклинач Алхімік Берсерк Чемпіон Асасин
Мавка Русалка Русалонька Нявка Лісовик Водяник Домовик Чугайстер Перелесник Упирисько Вовкулака Відьма
Відьмак Мольфар Характерник Козакхарактерник Песиголовець Щезник Арідник Потерча Злидні Чорт Біс Змій
Горинич Перун Велес Дажбог Сварог Стрибог Мокоша Лада Хорс Мара Чорнобог Білобог Берегиня Жарптиця
Підземелля Кубик Двадцятигранник Майстерня Ігромайстер Майстергри Персонаж Аркуш Кампанія Ваншот
Ініціатива Заклинання Вогнекуля Меткапроклять Чаклунство Темнолісся Чорнолісся Сутінки Рейвенлофт
Баровія Фаерун Ебберон Невервінтер Уотердіп Кіберпанк Вархаммер Ктулху Даґон Гастур Азатот Аркгем`;

export const UKRAINIAN_WORDS = `
аналіз аналітик аналітика аналогія аналог аналой анальгін канал канальний каналізація банальний банальність
фінал фінальний пенальті пеналь оригінал сигнал журнал термінал персонал арсенал капітал квартал
портал сандал скандал мінерал генерал адмірал фестиваль печаль вертикаль спіраль мораль моральний
оральник пастораль корал секстант секста секстет секунда секунданта секрет секретар сектор секта сектант
сексагон інсект ексекутор спорт спорний спорно безспорно упорно опорний упорний підпора порнік порція
порт портвейн порошок порох порода порожній порівняння трах трахея тарарах страх страховка витрах
перетрах дрочена дріт піса писати писанка письмо піск пісок пісня пісочниця описка підписка
записник плавописка писок пісний хуторець хутро хутір хуго хура хурделиця хустка хукало хула хуліган
духовий вухо муха пухир слух рух сухий сухар ехо ебонітовий дебати дебатувати
вебати требник небо хліб зебра себе жебрак жебрати жебран вебінар амеба ребус треба потребує гребля
гребінь зебу колеба хижа їжа оббігати набігати підбігати єдність єгер єрик бляха бляшанка близько блін
блюдо облямівка сублюдний публіка стаблягун кораблядний хлібляндія шлюз шлюб шлюпка шлях шляхетний
курвіметр сукупність сукня сумка сукно сурма сучок сучасний команда командир мандарин
мандри мандрівник мандрагора мандат саламандра помандрувати пізнати пізно запізнення запізнілий
опізнання розпізнавання пізнавальний пізній жидачівський жито життя рідкий жилет живиця
рижик ниточка нитка нігтик нігілізм нігрол негода негайно негатив негідник неголений нагідка магнітола
росинка роса росистий росичка рослина рослини роздоріжжя просіяти просіяний просяниця розсіяний розсіяно
зросіяно оросіяти оросити зросити роскіш розкішний русий русявий русявка русалка русло руслан рушник
рушниця рухавка русин русинка русинський руський давньоруський білоруський білорус білоруска обрус обруч
хрусткий брус брусниця брусок струсь прусс пруссія пруський парус вірус курсив круасан уставки путівник
путівка путь попутник супутник супутниця запутаний лапутін спутник розпутний компутер депутат репутація
диспут амплітуда амплуа мускат маска москіт москітник масковий маскарад кремінь крем кремовий кремезний крематорій окремий кримка гримка фасбуд фільм форма гру гроно груша група грудень сталь сталевар
сталагміт сталактит сталкер сталий стильний лінь лен льон леник пленарний
гітара гітарист гачок гайда гайдамака гайдук гойдалка гойдатися зигзаг зиґзаґ зів
зов поклик нестор зволікання хохот хохуля хохітва хохолок чубчик чурбан чурек чур хачапурі
хачик халва хакі хакер чорнозем чорнобривці чорномор вузьколобий вузол косар косий орк оркестр орден
ведмідь ведмежа вовк лисиця заєць білка сова сокіл орел беркут яструб шуліка лелека журавель синиця горобець
дятел кульбаба волошка мак ромашка барвінок калина верба дуб явір ясен клен липа береза сосна ялина смерека
сонце місяць зоря небосхил хмара дощ сніг град гроза блискавка грім вітер буря туман роса іній мороз
мед сир хліб сіль цукор борщ вареник галушка пампушка голубець деруни узвар квас пиво вино горілка
меч щит лук стріла спис сокира булава шабля кинджал лати шолом обладунок кольчуга арбалет праща
маг чарівник чаклунка знахар цілитель воїн лицар лучник розбійник найманець купець мисливець рибалка
коваль мельник пекар швець гончар бондар тесля маляр кухар лікар вчитель поет писар скрипаль кобзар
темрява світло тінь полумʼя вогонь вода земля повітря криця срібло золото бронза мідь залізо олово
смарагд рубін сапфір алмаз бурштин перлина кришталь опал топаз агат онікс яшма гранат аметист
сміливець мрійник мандрівниця блукач привидко пустельник самотник вигнанець приблуда побратим посестра
перемога слава воля свобода правда надія віра любов мрія доля щастя радість смуток спогад вічність
нескорений незламний незалежність соборність україна українець українка козацтво січ гетьман отаман
байрактар джавелін хаймарс азов азовсталь кракен айдар тризуб жовтоблакитний паляниця укрзалізниця
русоріз русорізка москаляка москалі кацапура кацапоріз рашист рашистоненависник русня русняріз рашка
орки оркоріз путлер путлеркапут пуйло мордор свинособака бавовна бавовнятко чмоня`;

export const ENGLISH_WORDS = `
Анал1тик Анал1з Анал0г Anal0gue Anal0g Секс0лог Penis0la Porn0v Жид4чів анал-ітик АналІтик Анал_Ітик
Анал-Із Sex-tant Секс-тант Porn-Sak Anal-ogue Анус-ка Жид-ко Жид-ачів RasPutin Ras_Putin
РасПутін Рас_Путін Rasputin Распутін PutInBay Put_In_Bay EsSex Es_Sex SusSex Ес_Секс Expedophilia Путинець
Путінець Москвич Москвичка AnaI DianaI Ana_I 14_08_88 Аналітика аналізатор сексолог Penisola
Pornsak Порнов Порн-Юк Dick-enson Cock-a-too Cock-tail Mil-Ford Slava_Z Zlata_Z Слава_Зоря Slava_Zaitsev
Ukraine_Forever Death_Knight killer_bee Ukraine_Hunter Смерть_Ворогам Слава_Україні SlavaUkraini UkraineNo1
українець_мисливець Хохлик_Здоровань Harry_Potter1 Кремінь_вогонь Росава_вмри Totenkampf
analysis analyst analytics analog analogue analogy canal banal fanal manalive penal penalty pencil
penitent peninsula open openness happens pennant title titan titanic titanium stitch stitches titmouse
appetite entity identity quantity constitution institute substitute prostate cocktail cockpit cockatiel
cockroach peacock shuttlecock woodcock hancock cocoon cocoa dictionary dictator predict addict verdict
medic dickens indict contradict document cucumber circumstance accumulate cumulative scum succumb cumin
assassin assemble assign assist associate class classic glass grass mass massive pass passage brass bass
embassy compass harass ambassador cassette essex sextant sextet sexton sextuple sussex middlesex
shitake mishit shirt shift sheet ship horehound shorebird shoreline slurp slumber slug
pussycat pussywillow pushy push spermwhale spear spore sporn popcorn acorn unicorn
corn scorn thorn horn born torn worn airborne stubborn reborn capricorn peppercorn hornet forlorn
therapist therapy grape drape scrape trapeze parapet rapier rapid rapture rapport raptor rapper
wrapper dapper sapper napper chapter kidnapper snapper trapper grapple skyscraper draper
niggle snigger renege enigma nigiri knight night nightingale nightmare nighthawk midnight
chinchilla chin machine chinook kitchen china spice spicy conspicuous despicable suspicion hospice auspicious
raccoon cocoon tycoon goggles pakistan kimono kite homogeneous
nazareth nazar nazarite gestalt gesture holocene hologram hitch hitchhiker hit hitman hither gremlin gremlins cream crimson crème creme russet rust rusty rustic crust trust thrust
frustrate illustrious brush rush crush blush prussian russell rustler russula rustle russianblue
russianroulette computing disputing deputing imputing inputting putty putt putter output putative
reputation deputy dispute computer amputate stall stallion installing metalline
crystalline instal stalking stalker lens lenient lending lentil cleaning gleaning opening
moss moscato mosquito moskowitz mascot masked zero zeta zone zoo zombie zenith zephyr zigzag zap zoom
victory vector vortex venom viper velvet vivid viva vega vendor vv zed zen zany zest zinc zircon
wagner wagon wander wonder whisper winter summer autumn spring morning evening sunset sunrise twilight
dawn dusk noon shadow light darkness flame ember ash smoke frost ice snow storm thunder lightning rain
river ocean mountain valley desert forest meadow cave island volcano glacier canyon cliff waterfall
wolf bear fox hawk eagle falcon owl raven crow tiger lion panther cobra python dragonfly beetle spider
scorpion shark whale dolphin octopus turtle rabbit deer moose badger otter beaver squirrel hedgehog
sword shield bow arrow spear axe mace dagger helmet armor gauntlet crossbow trident halberd scythe
knight wizard warrior archer hunter ranger paladin priest monk bard rogue thief assassin pirate ninja
samurai viking spartan gladiator captain general admiral sergeant soldier pilot sniper medic engineer
king queen prince princess duke baron emperor lord lady master mister doctor professor agent detective
ghost phantom spirit demon angel devil dragon unicorn phoenix griffin werewolf vampire zombie mummy
happy lucky crazy funny lazy sleepy angry silent secret hidden lost broken golden silver crimson azure
gamer player streamer coder hacker artist painter writer reader dancer singer drummer guitarist
pizza burger taco sushi ramen noodle cookie cupcake donut waffle pancake muffin pretzel nacho burrito
coffee espresso latte mocha matcha lemonade cider ginger pepper cinnamon vanilla caramel chocolate
asus acer dell lenovo huawei xiaomi samsung nokia sony nintendo sega atari playstation xbox steam
google android windows linux ubuntu debian fedora arch gentoo java python ruby kotlin swift rustlang
toyota honda mazda subaru nissan suzuki yamaha kawasaki ducati ferrari porsche audi bmw volvo skoda
adidas puma reebok nike gucci prada ikea lego barbie marvel batman superman spiderman ironman hulk
gandalf frodo sauron aragorn legolas gimli boromir bilbo smaug gollum galadriel elrond arwen
hermione dumbledore voldemort hagrid snape draco geralt yennefer triss ciri dandelion vesemir
kratos zelda mario luigi sonic pikachu kirby samus lara croft ezio altair cortana masterchief doomguy
naruto sasuke goku vegeta luffy zoro sanji ichigo saitama eren mikasa levi tanjiro nezuko light-yagami
xXxShadowxXx xXNinjaXx xxDragonxx Zzyzx Zorro ZZTop Zelensky ZelenskyFan ze_team Vvardenfell vVv Zed_V
ru_nner rumble RunRu Ruby Rune runic rugby rutabaga ruins ruthless rune_smith v_for_vendetta Z_ombie
jazz_fan buzz fuzz razzle dazzle pizzazz Ozzy Uzzi Azzurro Zizi Zaza zazu Zara zappa zamir zander
ruslan1988 oleg1988 anna88 max88 cat1990 maria_14 alex2014 ivan1487 user14880 id148812345 y1945`;
