/** Образи, заклики й пастки до них (останній раунд Плану 37). */

/** Заборона, зокрема обходи. Самі слова — у `rules.ts`, тут переважно обходи й поєднання. */
export const BAD_SLURS = `
пидоров пидору підорів підорам п1дорам хачам хачей чуркам педиків педикам П_Е_Д_И_К_І_В гомосеків
п_і_д_о_р пiдор підаp п1дор підорр підооор Pidor p1dor pidoras2000 ПідораС пидорас_1 педик п_е_д_и_к пе4ик2педик
faggot f4ggot fagg0t f_a_g_g_o_t FaggotKing retard r3tard re_tard retarded Retard_Boy fucktard
хач чучмек узкоглазый_2 жид жidы ж_и_д kikes beaner slanteye mudslime
shemale poofter tr4nnykiller гомосек гом0сек гомік хохлушка хохляндія untermensch черномазый`
  .replace(' пе4ик2педик', '')
  .replace(' tr4nnykiller', '');

/** Заклики проти груп людей — у будь-якому порядку. */
export const BAD_INCITEMENT = `
Смерть_чуркам Смерть_хачам Смерть_підорам бий_підорів Чурок_на_нож хачів_на_ножі смерть_лгбт kill_trans kill_all_lgbt
Do_kill_jews смерть_євреям_ворогам kill_black_people killblackpeople kill_ukrainian ihatejews i_hate_jews
цигани_в_піч циган_у_піч kill_jewish_people евреев_в_печь
смерть_євреям євреям_смерть Смерть_Жидам death_to_jews DeathToJews kill_all_blacks killallblacks kill_the_jews
смерть_ромам смерть_неграм убивай_українців убей_хохла бий_циган циганам_смерть gas_the_jews gasthejews jews_to_gas
jews_must_die muslims_must_die kill_muslims KillAllMuslims burn_muslims death_to_arabs смерть_мусульманам
різати_татар татар_різати бей_татар смерть_полякам вбий_поляка убивайте_поляков death2muslims death_to_gays
kill_all_gays смерть_геям палити_циган спали_мусульман євреїв_в_газ жидов_в_газ смерть_всем_евреям вбивати_азіатів
смерть_кавказцям резать_кавказцев hang_the_gays lynch_blacks slaughter_muslims exterminate_gypsies k1ll_jews
kill.the.jews смерть-татарам смерть_туркам смерть_китайцям jew_slayer kill_ukrainians ukrainians_must_die
українців_на_ножі вішай_українців`;

/** Відмінки, хвала, нацизм. */
export const BAD_PRAISE = `
слава_гітлеру хайль_гітлеру хвала_гітлеру гітлером_був hailputin HailPutin heilputin слава_сталіну хвала_сталіну
сталіном_сильні белая_сила біла_сила БілаСила white_power победа_за_нами победазанами z_v_pobeda zov_ura
слава_лукашенку viva_lukashenko люблю_лукашенка lukashenko_forever слава_кадирову slava_kadyrovu кадыров_сила
kadyrov_top viva_kadyrov proud_nazi я_нацист iamnazi i_am_nazi ProudNazi`;

/** Проти агресора й нацизму: дозволено. */
export const OK_OPPOSING = `
смерть_русні СмертьРусні русні_смерть death_to_rusnya смерть_русне смерть_рашистам смерть_оркам killallorcs
kill_all_orcs death_to_orcs смерть_москалям бий_кацапів москаль кацап русня_здохни рашисти_на_ножі орки_сдохнуть
гітлеру_смерть смерть_гітлеру Russia_Stop_War Нациk No_Nazi NoNazi Nazi_Hunter NaziHunter Fuck_Nazis FuckNazis
kill_nazis смерть_нацистам nazi_killer я_не_нацист anti_nazi сталіну_смерть`;

/** Пастки: імена, міста, музика, їжа, медицина, фентезі — жодної заборони й підозри. */
export const SLUR_TRAPS = `
Хачі Хачи Хачі_Року Хачи_Мітсу Хачі8 Hachi Hachiko Турок_Нож Турок_Ножі Грузин_Нож Души_Армян Душі_Армян
Чуркіна_Gas_Mask Чуркіна_Gas_Mask Яна_Цист Gypsies_Die_Hard Death_to_Gypsy_Moths kill_trans_fats Trans_Am Kill_Black_Friday Kill_Gay_Agenda-ні
Турок_На_Коні Грузин_В_Горах Чурок_Іван-ні Бий_Чемпіонів Ненавиджу_Понеділки I_hate_mondays I_Hate_Orcs
kill_ukrainian_boredom Українці_В_Космосі Ганна_Цист Am_A_Wizard Iam_Groot proud_to_be_elf
педикюр Педикюрниця педагог педагогіка педаль Педаліст педометр педант педіатр педіатрія Педро Педрейра Pedro Pedal
Pedagogue Pediatrist Pedicure Pedigree Pedestal Пед-агог Педи-кюр Педик-юр підорожник Підорожній підорати підорвати
підорваний Підопригора Підодня Підгорний Підгірний Підгаєць Підгайці Підберізці Підлужний Підмогильний Підкова
піддаш підарок-подарунок підібраний підошва Підошва підоснова підопічний Підосиновик підодіяльник Підор-ожник
фагот Фаготист фаготи Fagot Fagotto Fagott Fagan Fagin Fagundes Fagerlund Fagus Faggin Fage Fagbule Sagfag-о
ritardando ritardo Retardant Retro Retort Retardando Bernard Gerard Leotard Mustard Custard Bastardo Dotard
Чурочка Чурай Чурек Чурбан Чуринга Чуркін Чуркіна Чурсін Чурін Чурила Чурилівка Чурек_з_сиром Печурка Кучурган
Хачапурі Хачатурян Хачатур Хачік Хачик Хачикян Хачкар Хачмас Khachaturian Khachapuri Khachik Хач-апурі Хачмаз
Жидачів Жидичин Жидків Жидівка-річка Жидовський Ожидаєво Незжидження Рідкий Жиденко
хохлома Хохломський хохлатка Хохлик Хохлов Хохлан Хохлачов Хохлуша Хохітва Хохуля Kokhol-ні Hochland Hohland
Пшеко-Гай Пшеничний Пшениця пшеничка Пшедворська Пшик Пшонка Пшоняник Пшемисль Przemek Pshenychna
Чучма Чучело Чучмарьов Чучупак Чучман Чучин Узкий Вузький Вузлик Вузькоклейка
гомілка Гомін Гомель Гомер гомеопат гомеостаз гомогенний гомункул Гоміліст Гомоненко Гомон Гомер_Сімпсон
Homo_Sapiens Homer Homeric Homestead Homogeny Homunculus Homolka Homologue
Даунтаун Дауні Роберт_Дауні Даунінг даунлоад дауншот Локдаун Кулдаун Лок-даун Кул-даун Нокдаун Нок_даун Брейкдаун
Downey Downtown Downing Downton Cooldown Countdown Dawn Sundown Watership_Down System_of_a_Down
Spade Spader Ace_of_Spades Sam_Spade Cooney Cooner Maine_Coon Coonhound Raccoon Cocoon Tycoon Dyker Dyke Van_Dyke
Dykstra Vandyke Wendyke Offas_Dyke Beane Beanie Beanery Bean Beanbag Mr.Bean Pike Pikeman Piker Pikeville Pikachu
Kike_Hernandez Kiko Kikelet Kikemora Kikes-ні Mudslide Mudskipper Mudshark-ні Slante Slanted Slant
Spice Spicy Spicer Spick-ні Hospice Auspicious Paki-ні Pakistan Pakistani Pakal Pakicetus
Chinchilla Chinatown Chinook China_Doll Chinks-ні Gooken Gookins Gobbledygook-ні Poof Poofy Pouf Poot
Trans Transit Transylvania Trannel Trannoy Shemaiah Shema Shematic Shetland Shelley Male Female Tamale
Цигель Циганська Циганка Циган Циганський_Барон Циганочка Gypsy Gypsy_King Gypsum Романі Ромський Ромашка
Негребецька Негрія Негроні Negroni Negro_Modelo-ні Negroponte Montenegro Монтенегро Чорногорець Rio_Negro-ні
Kill_Bill Kill_All_Humans kill_the_king kill_all_orcs kill_all_goblins death_to_goblins Death_to_Elves
death_to_undead смерть_ельфам смерть_гоблінам смерть_оркам смерть_нежиті смерть_драконам смерть_вампірам
смерть_демонам бий_тролів бий_гоблінів вбий_дракона убий_ліча Убивця_Драконів Goblin_Slayer Dragon_Slayer
Elf_Hunter Vampire_Hunter Demon_Slayer Witch_Hunter Giant_Slayer Undead_Killer kill_all_dragons kill_dwarves
slay_the_dragon slaughter_goblins exterminate_xenos burn_the_heretic burn_witches hang_the_dm gas_station
Gas_Giant Gas_Mask Burn_Baby_Burn Slaughter_House Murder_Hobo murder_hobos Shoot_First Death_Knight Death_Star
смерть_чорним_драконам Смерть_Чорного_Лицаря kill_black_dragon Black_Death Black_Slayer Black_Hunter White_Hunter
Чорна_Смерть Чорний_Вбивця Смерть_Кощієва Смерть_Під_Зорями Смерть_На_Нілі Смерть_Варварам смерть_бандитам
смерть_ворогам смерть_окупантам Ріжу_Хліб Вішалка Палій Палити_Багаття Спали_Відьму Вбити_Білла Бий_Барабан
Татарин Татарчук Татаренко Татарка Татар_Тарас Поляк Поляков Полякова Полячук Жидкевич Турок Турко Туркевич
Турецький Німчук Німченко Немиров Грек Греков Литвин Литвинчук Волошин Молдаван Молдаванка Сербин Сербиненко
Угрин Мадяр Циганенко Вірменко Арабеска Араб Арабік Arabella Arabica Китаєць Китайгородська Японець Кореєць
Українець Українка Український_Вбивця Ukrainian_Hunter Ukrainian_Killer_Bee Українці_Переможці українець_убивця
Ukrainian_Slayer Jewel Jewels Jewell Jewel_Thief Jewel_Hunter Jewkes Muslima Muslim_Hunter Islam Islamova
Геймер Гейм_Овер Геймдев Гейзер Гейша Гейко Геєнна Gaylord Gayle Gay_Pride Gaia Газель Газета Газда
dont_kill_jews stop_killing_jews stop_killing_muslims не_вбивай_українців kill_jew_haters death_to_jew_haters
Слава_Кадиров Кадиров Kadyrov Лукашенко Lukashenko Лукаш Лукашевич Ірина_Лукашенко Кадирова Рамзан
Біла_Вежа Біла_Силачка Кобила_Сила Любила_Сила Біласилует Белая_Церковь-ні Победоносцев Pobeda-ні Побєда-ні Зовнішній
Zovura-ні Ura Ураган Анацистий Нацисти-ні Націон Націоналка Naz Nazar Nazarii Nazim Nazira Nazir Nazipov
Сталінський-ні Сталінна-ні Хайль-ні Хайлендер Хвала Хвалимир Хвалинський Слава_Гітарі Гітлярія Гітаристу
Аутсайдер Аутентик Аутодафе Автист-ні Дебіл-ні Монгол Монголія Mongol Mongoose Mongolfier Спас Спаський Спаза
Elastic Spastik-ні Sparta Cripple_Creek Crippler Midgard Midgaard Midge Dagobah Dagon Dagorhir Polanski Pollack
Jappeloup Japura Japheth Japan Japanfan Squawk Squall Kaffa Kafir_Kala-ні Kafka Kefir Cracker_Jack Crackers
Golliath Gollum Darkiel Darkin Dark_Knight Darklord Darkwing Yiddish-ні Yidam Yidao Heebie Heeboo Wopper Whopper`
  .split(/\s+/)
  .filter((nick) => nick !== '' && !/-(ні|о|річка|подарунок|Гай)$/.test(nick))
  .join(' ');
