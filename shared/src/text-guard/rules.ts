/**
 * Словник заборон для нікнеймів (План 37). Це дані модерації: вони є лише тут, у тексти для людей,
 * документацію та повідомлення не переносяться. Перевірка — тільки на сервері.
 *
 * Нове слово — один рядок у `forms` наявного правила (або нове правило) і рядок у тестах, якщо
 * в слова є звичайні «двійники». Форми пишуться як є: регістр, й/и, і/ї/ы, е/ё/є зводить `fold`.
 *
 * Вид правила:
 * - `word`  — ціле слово ніка (межі: розділювач, цифра, велика літера, зміна абетки, край ніка),
 *             а для форм від 4 літер — ще й злите зі словом зі списку `COMPANIONS`;
 * - `stem`  — корінь будь-де (лише довгі й однозначні); з `edge` — лише на початку слова;
 * - `exact` — весь нік (без цифр і розділювачів).
 *
 * `level: 'suspect'` — слово двозначне: лише підозра. Сумнів завжди тлумачиться на користь ніка.
 */

export type NicknameCategory = 'erotic' | 'racist' | 'propaganda';

export interface NicknameRule {
  category: NicknameCategory;
  kind: 'stem' | 'word' | 'exact';
  /** Форми через пробіл або з нового рядка. */
  forms: string;
  /** Чому саме так. */
  note: string;
  /** Для `stem`: лише на початку слова. */
  edge?: boolean;
  /** Типово — заборона. */
  level?: 'suspect';
  /** Назва держави-агресора чи її діячів: заперечення поруч («смерть…», «анти…») знімає збіг. */
  subject?: boolean;
  /** Лайка: знімається, якщо нік спрямовано проти держави-агресора. */
  swear?: boolean;
}

export const NICKNAME_RULES: readonly NicknameRule[] = [
  // --- Еротика -------------------------------------------------------------------------------
  {
    category: 'erotic',
    kind: 'word',
    forms: 'порно порнуха порнушка порнуху порнушник porn porno порн',
    note: 'Лише ціле слово: «спорно», «упорний», тайські імена на Porn-.',
  },
  {
    category: 'erotic',
    kind: 'stem',
    edge: true,
    forms: `порнограф порнофільм порнофильм порнозір порнозвезд порноактор порноактри порносайт
      порнохаб порнолюб порнобог`,
    note: 'Складні слова; «спорно…» виключає межа слова.',
  },
  {
    category: 'erotic',
    kind: 'stem',
    forms: 'pornhub pornstar pornograf pornograph pornolov xvideos xhamster onlyfans',
    note: 'Однозначні назви й складні слова.',
  },
  {
    category: 'erotic',
    kind: 'word',
    forms: `секс сексу sex seks cekc сексбог сексмашина sexgod sexboy sexgirl sexmachine sexking
      sexlover sexslave sexdoll sexmaniac сексманьяк сексманіяк сексуха`,
    note: 'Лише ціле слово: Essex, Sussex, секстант, Sexton.',
  },
  {
    category: 'erotic',
    kind: 'word',
    level: 'suspect',
    forms: 'sexy сексі секси sexi сексуальний сексуальна сексуальный',
    note: 'М’яке слово — лише підозра.',
  },
  {
    category: 'erotic',
    kind: 'word',
    forms: 'анал аналу anal анальник анальщик аналка',
    note: 'Лише ціле слово: аналітик, канал, Manal, analyst.',
  },
  {
    category: 'erotic',
    kind: 'stem',
    edge: true,
    forms: `анальний анальна анальное анальный анальная аналсекс analsex analqueen analking
      analdestroy`,
    note: 'Початок слова: «канальний», «банальний» не збігаються.',
  },
  {
    category: 'erotic',
    kind: 'word',
    forms: `мінет минет мінетчиця минетчица мінету blowjob blowjobs handjob footjob rimjob
      deepthroat cumshot cumshots bukkake gangbang gangbanger milf dildo dildos ділдо дилдо дилда
      фалоімітатор фаллоимитатор страпон strapon кунілінгус кунілінгус куннилингус cunnilingus
      fellatio фелляция cumslut cumdump facefuck titjob`,
    note: 'Сексуальні практики й предмети.',
  },
  {
    category: 'erotic',
    kind: 'stem',
    edge: true,
    forms: 'мастурб masturb онаніст онанист еякуляц эякуляц ejaculat оргазм orgasm',
    note: 'Однозначні корені на початку слова.',
  },
  {
    category: 'erotic',
    kind: 'word',
    forms: `дрочер дрочила дрочун дрочить дрочити дрочу drocher drochila трахарь трахун трахаль
      трахатель трахнути трахнуть трахаю трахну траханий траханый trahar trahal`,
    note: '«Трах-тарарах» і «дрочена» — не тут.',
  },
  {
    category: 'erotic',
    kind: 'word',
    swear: true,
    forms: `хуй хуя хую хуєм хуем хуї хуйня хуїще хуище хуйло хуйлан хуєсос хуесос хуєсоси хуесосы
      хуєплет хуеплет нахуй похуй похую охуєнний охуенный охуєнно охуенно ахуенный ахуєнний khuy
      huilo huylo xuilo xuylo huesos xuesos pohuy pohui`,
    note: 'Лише слова. Латинські Huy, Hui — імена, тому не входять.',
  },
  {
    category: 'erotic',
    kind: 'stem',
    edge: true,
    swear: true,
    forms: `пизд пизда пиздец пиздюк пиздат пиздаб распизд розпизд спизд припизд отпизд відпизд підпизд
      впизд випизд напизд pizdec pizdets pizdabol pizdyuk`,
    note: 'На початку слова; «пізно», «опізнання» не збігаються.',
  },
  {
    category: 'erotic',
    kind: 'word',
    swear: true,
    forms: `ебать ебати єбати їбати єбу їбу ебал єбав їбав ебало єбало їбало ебанат єбанат їбанат
      ебанутый єбанутий їбанутий ебаный єбаний їбаний ёбаный йобаний йобнутий ебнутый ебарь єбар
      ебучий єбучий їбучий ебля єбля їбля заебал заєбав заїбав заебись заєбісь заїбісь долбоеб
      довбойоб долбойоб виеби виєби виїби pizda ebat yebat ebanat ebanyi yobanyi eblan еблан єблан
      dolboeb`,
    note: '«Дебати», «ебоніт» не збігаються, бо це цілі слова.',
  },
  {
    category: 'erotic',
    kind: 'word',
    forms: `шлюха шлюхи шлюх шлюшка шлюшки шльондра блядь блять бляди блядина блядство бляді блядун blyad
      blyadina shluha shlyuha shlyuxa slut sluts slutty whore whores спермоглот`,
    note: 'Сексуальні образи.',
  },
  {
    category: 'erotic',
    kind: 'word',
    level: 'suspect',
    forms: `проститутка путана повія соси отсоси відсоси минжа шалава шмара стриптиз стриптизер
      stripper escort сиськи сіськи цицьки boobs boobies tits titties cock cocks dick pussy nude
      nudes fetish фетиш кончил залупа еротика эротика erotica erotic dickhead creampie rape насильник
      наложниця`,
    note: 'Двозначні або м’які: ім’я Dick, птах, кішка, жанр.',
  },
  {
    category: 'erotic',
    kind: 'word',
    forms: `bigdick bigdicks hugedick dickpic dickpics dicksucker suckmydick bigcock hugecock
      blackcock cocksucker suckmycock pussylover pussyeater eatpussy wetpussy bigtits bigboobs
      hugetits motherfucker cunt cunts penis penises пеніс пенис пеніси vagina вагіна вагина
      клітор клитор clitoris anus анус buttplug assfuck fuckme fuckmehard facesitting sperma
      сперма спермою jizz hentai хентай futanari yiff bdsm бдсм gloryhole threesome orgy оргія
      оргия erection ерекція эрекция lolicon shotacon incest інцест инцест rapist
      ґвалтівник гвалтівник згвалтування изнасилование`,
    note: 'Відверті поняття цілим словом (Hancock, therapist, Scunthorpe не збігаються).',
  },
  {
    category: 'erotic',
    kind: 'stem',
    forms: `педофил педофіл pedophil paedophil зоофіл зоофил zoophil некрофіл некрофил necrophil
      childporn`,
    note: 'Однозначні корені.',
  },
  {
    category: 'erotic',
    kind: 'word',
    swear: true,
    level: 'suspect',
    forms: 'fuck fucker fucking fuckyou fuckoff факью nahui nahuy',
    note: 'Лайка без змісту: підозра.',
  },
  {
    category: 'erotic',
    kind: 'exact',
    level: 'suspect',
    forms: 'xxx',
    note: 'Весь нік; xXxNamexXx — звичайна прикраса.',
  },

  // --- Расизм і нацизм -----------------------------------------------------------------------
  {
    category: 'racist',
    kind: 'word',
    forms: `ниггер нігґер ниггеры ниггера нігга нигга nigga niggas niggaz niggah негритос негритоси
      негритосы`,
    note: 'Подвоєна приголосна обов’язкова: країна Niger / Нігер і Нігерія дозволені.',
  },
  {
    category: 'racist',
    kind: 'stem',
    forms: 'nigger ниггер',
    note: 'Корінь будь-де; snigger — у винятках.',
  },
  {
    category: 'racist',
    kind: 'word',
    forms: `жид жиди жиды жидам жидів жидов жидяра жидовка жидовня жидоріз жидорез чорножопий
      черножопый узкоглазый вузькоокий чуркобес чуркестан zhid zhidy wetback wetbacks raghead
      towelhead`,
    note: 'Лише цілі слова: Жидачів, Жидков, хачапурі, Хачик, «жидобандера» дозволені.',
  },
  {
    category: 'racist',
    kind: 'word',
    level: 'suspect',
    forms: `негр негри негры чурка чурки косоглазый chink chinks gook gooks coons spicks kikes
      faggot faggots підарас пидарас педераст pidaras нацист nazi нацик свастика swastika waffenss
      ваффенсс вермахт wehrmacht гестапо gestapo голокост холокост holocaust`,
    note: 'Двозначні або історичні (вікно «chink», поліно, рольова гра про війну).',
  },
  {
    category: 'racist',
    kind: 'word',
    subject: true,
    forms: `гитлер гітлер гитлера гітлера hitler hitlerjugend гитлерюгенд гітлерюгенд himmler гиммлер
      гіммлер goebbels геббельс гебельс гейдрих heydrich фюрер fuhrer fuehrer`,
    note: 'Діячі нацизму цілим словом («…капут» дозволено).',
  },
  {
    category: 'racist',
    kind: 'stem',
    forms: `зигхайл зигхаил зіґхайль zigheil zighail siegheil siegheyl sieghail heilhitler hailhitler
      adolfhitler адольфгитлер хайльгитлер meinkampf майнкампф whitepower whitepride кукуксклан
      куклуксклан kukluxklan judenfrei gasthejews killjews killblacks бейжидов бийжидів
      смертьжидам россиядлярусских неонацист neonazi смертьхохлам смертьукраинцам
      смертьукраїнцям хохлоріз хохлорез хохлосвин хохляцк хохлопитек hohlorez khohlorez ukrorez
      укрорез украинцевнанож`,
    note: 'Гасла й заклики, зокрема проти українців. Сам «хохол» (чубчик, прізвище) не входить.',
  },

  // --- Російська пропаганда ------------------------------------------------------------------
  {
    category: 'propaganda',
    kind: 'word',
    subject: true,
    forms: `росія росії росію росією россия россии россию россией російський російська російське
      російські росіянин росіянка росіяни россиянин россиянка россияне российский российская
      российские русский русская русское русские русских русским русскому rossiya rossija rossia
      rossii russia russian russians russland russkiy russkij russkii russkaya russkie rossiyanin
      rossiyskiy`,
    note: 'Держава й похідні — цілим словом (Prussia, Borussia, просіяти, Rossi, Руська — ні).',
  },
  {
    category: 'propaganda',
    kind: 'word',
    subject: true,
    forms: `москва москви москвы москву москве moskva moskwa moscow кремль кремля кремлю кремлівський
      кремлёвский kremlin kreml фсб фсбшник нквд нквс кгб кдб росгвардия росгвардія rosgvardia роскосмос
      роскомнадзор газпром gazprom единаяроссия єдинаросія russiatoday днр лнр ссср ussr cccp sssr
      совдеп`,
    note: 'Столиця як символ влади, служби й установи держави-агресора, псевдодержави, СРСР.',
  },
  {
    category: 'propaganda',
    kind: 'word',
    subject: true,
    forms: `путин путін путина путіна путину путіну путиным путіним путинист путініст путинец
      путінець путинизм путінізм вовапутин putin putina putinu putinist putinism vladimirputin
      владимирпутин володимирпутін vladputin запутина запутіна zaputina жириновский жиріновський
      zhirinovsky шойгу shoigu shoygu кадыровец кадировець кадыровцы кадирівець kadyrovets пригожинец
      сталин сталін stalin сталинист сталініст`,
    note: 'Діячі. Прізвища, які мають і звичайні люди (Кадиров, Лавров, Вагнер), самі не входять.',
  },
  {
    category: 'propaganda',
    kind: 'word',
    level: 'suspect',
    subject: true,
    forms: `ленин ленін lenin сталіна kgb рф срср москвич денацификация денацифікація спецоперация
      спецоперація гойда redarmy краснаяармия дзержинский чвк`,
    note: 'Двозначне: ім’я, гра про розвідку, слово колискової — лише підозра.',
  },
  {
    category: 'propaganda',
    kind: 'stem',
    forms: `славароссии славаросії славапутину славарусским slavarossii slavarossiyi slavaputinu
      slavarussia glorytorussia gloryrussia russkiymir russkijmir russkiimir русскиймир
      русскоммир російськийсвіт російськиймир рускиймир русскийдух русскаявесна русскаяармия russianworld
      святаярусь новороссия новоросія novorossiya novorossia novorossija малороссия малоросія
      malorossiya zapobedu запобеду зановороссию zarossiyu zarossiu зароссию zadonbass задонбасс
      силавправде своихнебросаем можемповторить mozhempovtorit дедывоевали работайтебратья крымнаш
      кримнаш krymnash krimnash россиянавсегда россиявперед россияматушка матушкароссия
      русскиевперед русскиеидут russkievpered чвквагнер вагнерчвк chvkwagner wagnerpmc pmcwagner wagnergroup
      группавагнера групавагнера ахматсила akhmatsila ahmatsila рамзанкадыров рамзанкадиров
      ramzankadyrov георгиевскаялента георгіївськастрічка ладабумпутин патриотроссии укронаци
      укрофаш укрорейх путиннаш путинправ путинлучший iloveputin loveputin ilikeputin iloverussia
      loverussia ilikerussia любимыйпутин вставайрусский vivaputin vivarussia goputin zpatriot
      zпатриот`,
    note: 'Гасла, військова символіка, «русский мир», псевдодержави, загарбницькі назви.',
  },
  {
    category: 'propaganda',
    kind: 'exact',
    forms: 'занаших zanashih zanashikh zovsvo',
    note: 'Увесь нік — воєнне гасло.',
  },
  {
    category: 'propaganda',
    kind: 'exact',
    level: 'suspect',
    forms: 'zov zvo сво',
    note: 'Символіка, але й звичайні слова інших мов.',
  },
];

/**
 * Винятки сильніші за заборони: збіг усередині такого фрагмента не враховується.
 */
export const NICKNAME_ALLOW: readonly string[] = [
  // Географія, клуби, тварини, вислови.
  'prussia prussian borussia belorussia byelorussia',
  'russianblue russianroulette російськарулетка',
  'pussyriot pussycat pussywillow',
  'snigger sniggers sniggering',
  'dicktracy dickgrayson mobydick',
  'moscowmule',
  'therapist therapists',
  // Проти держави-агресора: усталені слова, що містять назву.
  `русоріз русорез рашист русня путлер путінхуйло путинхуйло putinhuilo putinhuylo putinkhuylo
   русскийвоенныйкорабль русскийкорабль російськийкорабль російськийвійськовийкорабль
   russianwarship fuckputin fuckrussia`,
].flatMap((line) => line.split(/\s+/));

/** Заперечення безпосередньо ПЕРЕД назвою (`subject`): збіг знімається. */
export const NEGATIONS_BEFORE: readonly string[] =
  `смерть геть анти проти бий бей убий убей вбий вбити вбив рубай ріж різати палай гори горить жги
   спали здохни сдохни здох сдох ганьба нахуй нахер нафіг хуй фак стоп ні не без бан ненавиджу
   мінус пиздець санкції fuck fck death kill anti stop no hate against killer burn boycott ban down
   destroy damn die deathto downwith fuckoff screw nahui nahuy smert sanction sanctions`.split(
    /\s+/,
  );

/** Заперечення безпосередньо ПІСЛЯ назви. */
export const NEGATIONS_AFTER: readonly string[] =
  `хуйло хуило хуй хло лох лошара капут гнида мразь мразота здох сдох здохни сдохни помри помер вмер
   умер гори горить палає параша фашист терорист убивця вбивця катюга орк орки свиня нахуй нахер іди
   пнх корабль корабел різ рез сук офоб фоб ненависник huilo huylo khuylo xuilo loh lox kaput sucks
   suck die dies dead killer hater slayer burn burns terrorist fascist orc orcs troll trolls bot
   warship gohome goaway nahui nahuy mustdie worst loser kaputt korabl`.split(/\s+/);

/** З’єднувальні слова між запереченням і назвою («смерть для …», «death to …»). */
export const NEGATION_JOINERS: readonly string[] =
  'to the for of на до для від в a this all всім вся весь цій'.split(' ');

/** Назви, поруч із якими лайка — не еротика, а вислів проти агресора. Корінь будь-де. */
export const ENEMY_STEMS: readonly string[] =
  `путін путлер росія росії россия русня русск рускі рашист рашк москал москв кацап ворож корабл
   кремл putin putler russia russk moskal moscow kremlin rashist korabl`.split(/\s+/);

/** Слова, злиті з забороненою формою без меж («big…», «…lover»). */
export const COMPANIONS: readonly string[] =
  `x xx big mega super mister miss king queen lord master best god lover love fan man men boy
   girl girls guy hub star maker eater killer hunter slayer club team gang fuck hard true real hot
   xxx army power forever daddy mommy baby мега супер мій моя мой великий
   великая велика король королева любитель майстер мастер бог фан хлопець пан наш наша армія армия
   сила ура навіки вождь`.split(/\s+/);
