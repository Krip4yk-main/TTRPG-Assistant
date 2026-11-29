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

export type NicknameCategory = 'erotic' | 'racist' | 'propaganda' | 'slur';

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

/** Основи з відмінковими закінченнями (і без них). */
const cases = (stems: string, endings: string): string =>
  stems
    .split(' ')
    .flatMap((stem) => ['', ...endings.split(' ')].map((ending) => stem + ending))
    .join(' ');

/** Усі поєднання «початок + кінець» двох переліків форм. */
const combine = (starts: string, ends: string): string =>
  starts
    .split(' ')
    .flatMap((start) => ends.split(' ').map((end) => start + end))
    .join(' ');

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
      хуєплет хуеплет нахуй похуй похую охуєнний охуенный охуєнно охуенно ахуенный ахуєнний рускийхуй русскийхуй khuy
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
      nudes fetish фетиш кончил залупа еротика эротика erotica erotic dickhead creampie rape orgy оргія оргия насильник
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
      сперма спермою jizz hentai хентай futanari yiff bdsm бдсм gloryhole threesome
      erection ерекція эрекция lolicon shotacon incest інцест инцест rapist
      ґвалтівник гвалтівник згвалтування изнасилование`,
    note: 'Відверті поняття цілим словом (Hancock, therapist, Scunthorpe не збігаються).',
  },
  {
    category: 'erotic',
    kind: 'stem',
    edge: true,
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
  // --- Образи груп людей: етнічні, релігійні, гомо- і трансфобні, за станом здоров'я -------
  // Образи на адресу агресора та його війська сюди не входять (рішення власника).
  {
    category: 'slur',
    kind: 'word',
    forms: `ниггер нігґер ниггеры ниггера нігга нигга nigga niggas niggaz niggah негритос негритоси
      негритосы негрила sandnigger jigaboo jiggaboo porchmonkey junglebunny pickaninny`,
    note: 'Подвоєна приголосна обов’язкова: країна Niger / Нігер і Нігерія дозволені.',
  },
  {
    category: 'slur',
    kind: 'stem',
    forms: 'nigger ниггер',
    note: 'Корінь будь-де; snigger — у винятках.',
  },
  {
    category: 'slur',
    kind: 'word',
    forms: `жид жиди жиды жидам жидів жидов жидяра жидовка жидовня жидоріз жидорез чорножопий
      черножопый чорнозадий чернозадый чорномазий черномазый узкоглазый вузькоокий чуркам чурками чуркобес чуркестан хач хачам хачами хачей чучмек чучмеки циганва цыганва хохлушка хохляндія
      хохляндия zhid zhidy kikes wetback wetbacks raghead ragheads towelhead zipperhead beaner beaners
      gyppo slanteye slanteyes mudslime mudslimes cameljockey untermensch унтерменш`,
    note: 'Етнічні й релігійні. Лише цілі слова: Жидачів, Хачатурян, хачапурі, Хачик дозволені.',
  },
  {
    category: 'slur',
    kind: 'word',
    forms: `${cases('підор підар підорас підарас гомосек гомік педик педераст', 'а у ом ам ами ах ів и')}
      ${cases('пидор пидар пидорас пидарас гомосек гомик педик педераст', 'а у ом ам ами ах ов ы и')}
      підор підори підора підорас підораси підорок підар підари підарас підараси підрила пидор пидоры
      пидар пидары пидорас пидорасы пидарас пидарасы пидорок пидрила педик педики педрила педераст
      педерасти педерасты гомосек гомосеки гомік гоміки гомик гомики гомосятина заднеприводный
      трансуха pidor pidory pidar pidoras pidaras pidarasy gomosek faggot faggots faggy poofter
      battyboy shemale shemales`,
    note: 'Гомо- й трансфобні. Цілі слова: підорожник, підорвати, педикюр, фагот дозволені.',
  },
  {
    category: 'slur',
    kind: 'word',
    forms: 'retard retards retarded fucktard libtard дцпшник',
    note: 'За станом здоров’я; retardant, ritardando не збігаються.',
  },
  {
    category: 'slur',
    kind: 'word',
    level: 'suspect',
    forms: `негр негри негры чурка чурки чурок пшек пшеки pikey pikeys darkie darkies косоглазый хохол хохлы хохли khokhol hohol chink chinks gook gooks coons spicks
      paki pakis polack fag fags tranny trannies lesbo даун аутист spastic mongoloid`,
    note: 'Двозначні: щілина, порода кота, чубчик і прізвище, стан здоров’я, сигарета.',
  },
  {
    category: 'racist',
    kind: 'word',
    level: 'suspect',
    subject: true,
    forms: 'нацист нацисти нацисты нацистам нацистів нацистов nazi nazis',
    note: 'Рольова гра про війну й заперечення («Nazi_Hunter») — не прославляння.',
  },
  {
    category: 'racist',
    kind: 'word',
    forms: 'белаясила біласила',
    note: 'Гасло; лише окремими словами («Кобила_Сила» не збігається)',
  },
  {
    category: 'racist',
    kind: 'word',
    level: 'suspect',
    forms: `свастика swastika waffenss ваффенсс вермахт wehrmacht гестапо gestapo голокост холокост
      holocaust`,
    note: 'Історичні слова.',
  },
  {
    category: 'racist',
    kind: 'word',
    subject: true,
    forms: `гитлер гітлер гитлера гітлера гитлеру гітлеру гитлером гітлером hitler hitleru hitlerjugend гитлерюгенд гітлерюгенд himmler гиммлер
      гіммлер goebbels геббельс гебельс гейдрих heydrich фюрер fuhrer fuehrer`,
    note: 'Діячі нацизму цілим словом («…капут» дозволено).',
  },
  {
    category: 'racist',
    kind: 'stem',
    forms: `зигхайл зигхаил зіґхайль zigheil zighail hailputin heilputin хайльпутін славагітлеру славагитлеру хвалагітлеру хвалагитлеру
      хайльгітлеру slavahitleru siegheil siegheyl sieghail heilhitler hailhitler
      adolfhitler адольфгитлер хайльгитлер meinkampf майнкампф whitepower whitepride кукуксклан
      куклуксклан kukluxklan sstotenkopf judenfrei jewkiller kikekiller россиядлярусских неонацист neonazi хохлоріз хохлорез хохлосвин хохляцк хохлопитек смертьхохлам hohlorez khohlorez ukrorez
      укрорез украинцевнанож`,
    note: 'Гасла й заклики, зокрема проти українців. Сам «хохол» (чубчик, прізвище) не входить.',
  },

  {
    category: 'racist',
    kind: 'stem',
    forms: [
      combine('смерть', 'україні украине'),
      combine('smert', 'ukraini ukrayini ukraine ukrainian ukraincam ukraintsam'),
      combine('бий бей убий убей знищ уничтожь', 'україну украину'),
      combine('україна украина', 'здохни сдохни вмри умри капут'),
      combine('kill fuck burn destroy death deathto downwith', 'ukraine ukraina'),
      combine('ukraine ukraina', 'mustdie mustburn kaput'),
    ].join(' '),
    note: 'Заклики проти України (дзеркальні до дозволених проти агресора).',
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
    forms: `москва москви москвы москву москве moskva moskwa moscow кремль кремля кремлю кремлем кремлівський
      кремлёвский kremlin kreml фсб фсбшник нквд нквс кгб кдб росгвардия росгвардія rosgvardia роскосмос
      роскомнадзор газпром gazprom единаяроссия єдинаросія russiatoday днр лнр ссср ussr cccp sssr
      совдеп`,
    note: 'Столиця як символ влади, служби й установи держави-агресора, псевдодержави, СРСР.',
  },
  {
    category: 'propaganda',
    kind: 'word',
    subject: true,
    forms: `путин путін путина путіна путину путіну путиным путіним путинист путініст путинизм путінізм вовапутин putin putina putinu putinist putinism vladimirputin
      владимирпутин володимирпутін vladputin жириновский жиріновський
      zhirinovsky шойгу shoigu shoygu кадыровец кадировець кадыровцы кадирівець kadyrovets пригожинец
      сталин сталін сталину сталіну сталином сталіном stalin stalinu сталинист сталініст`,
    note: 'Діячі. Прізвища, які мають і звичайні люди (Кадиров, Лавров, Вагнер), самі не входять.',
  },
  {
    category: 'propaganda',
    kind: 'word',
    level: 'suspect',
    subject: true,
    forms: `ленин ленін lenin сталіна kgb рф срср rosiya rosija rosiia денацификация денацифікація спецоперация
      спецоперація гойда redarmy краснаяармия дзержинский чвк`,
    note: 'Двозначне: ім’я, гра про розвідку, слово колискової — лише підозра.',
  },
  {
    category: 'propaganda',
    kind: 'stem',
    forms: `славароссии славаросії славапутину славарусским slavarossii slavarossiyi slavaputinu
      slavarussia glorytorussia gloryrussia русскийдух русскаявесна русскаяармия
      святаярусь новороссия новоросія novorossiya novorossia novorossija малороссия малоросія
      malorossiya zapobedu запобеду зановороссию zarossiyu zarossiu зароссию zadonbass задонбасс
      силавправде своихнебросаем можемповторить mozhempovtorit дедывоевали работайтебратья крымнаш
      кримнаш krymnash krimnash россиянавсегда россиявперед россияматушка матушкароссия
      русскиевперед русскиеидут russkievpered чвквагнер вагнерчвк chvkwagner wagnerpmc pmcwagner wagnergroup
      группавагнера групавагнера ахматсила akhmatsila ahmatsila рамзанкадыров рамзанкадиров
      ramzankadyrov георгиевскаялента георгіївськастрічка ладабумпутин патриотроссии укронаци
      укрофаш укрорейх путиннаш путинправ путинлучший iloveputin loveputin ilikeputin iloverussia
      loverussia ilikerussia любимыйпутин вставайрусский vivaputin vivarussia goputin славасталіну славасталину хвалапутіну хвалапутину победазанами zvpobeda zpobeda zovpobeda
      zpatriot
      zпатриот slavarosiyi slavarosii slavarosiya slavarosija slavarosiji zarosiyu loverosiya
      loverosija vivarosiya vivarosija rosiyaforever rosijaforever rosiyavpered rosijavpered`,
    note: 'Гасла, військова символіка, «русский мир», псевдодержави, загарбницькі назви.',
  },
  {
    category: 'propaganda',
    kind: 'stem',
    subject: true,
    forms: `russianworld русскиймир русскоммир російськийсвіт російськиймир рускиймир russkiymir russkijmir
      russkiimir`,
    note: 'Гасло, яке можна й заперечити («геть…»).',
  },
  {
    category: 'propaganda',
    kind: 'stem',
    edge: true,
    forms: 'славарф slavarf славазов slavazov',
    note: 'На початку слова: «Ярослава Р. Ф.» не збігається.',
  },
  {
    category: 'propaganda',
    kind: 'exact',
    forms: 'zovura занаших zanashih zanashikh zovsvo запутина запутіна zaputina',
    note: 'Увесь нік — воєнне гасло.',
  },
  {
    category: 'propaganda',
    kind: 'word',
    forms: [
      combine('слава хвала slava', 'лукашенку кадырову кадирову lukashenku kadyrovu kadirovu'),
      combine(
        'люблю любімо viva hail love ilove ilike за',
        'лукашенко лукашенка лукашенку кадыров кадирова кадырова lukashenko lukashenka kadyrov',
      ),
      combine(
        'лукашенко лукашенка кадыров lukashenko lukashenka kadyrov',
        'топ сила герой красава навсегда навіки наш forever top best hero king',
      ),
    ].join(' '),
    note: 'Хвала союзникам агресора; самі прізвища дозволені.',
  },
  {
    category: 'propaganda',
    kind: 'exact',
    level: 'suspect',
    forms: 'славалукашенко slavalukashenko',
    note: 'Хвала або ім’я Слава з прізвищем.',
  },
  {
    category: 'propaganda',
    kind: 'exact',
    level: 'suspect',
    forms: 'zov zvo сво',
    note: 'Символіка, але й звичайні слова інших мов.',
  },
];

/** Звичайні слова, у яких заборонена форма стоїть без меж. Розділені («the_rapist») не рахуються. */
export const NICKNAME_ALLOW: readonly string[] =
  `prussia prussian borussia belorussia byelorussia snigger sniggers sniggering therapist
   therapists`.split(/\s+/);

/**
 * Звичайні слова й вислови, які лишаються дозволеними і з розділювачем, великою літерою чи цифрою
 * всередині («Анал-ітик», «Анал1з», «Ras_Putin»): збіг має починати слово ніка.
 */
export const NICKNAME_ALLOW_SPLIT: readonly string[] = `
  аналіз аналит аналог аналой анальгін аналекти analys analyz analyt analog analec analis analiz
  секста секстет секстил секстин сексолог sexta sextet sexto sextup sextil sexolog sexsmith
  essex sussex middlesex wessex ессекс сассекс міддлсекс вессекс
  pornsak pornthip porntip pornchai pornic pornov порнов порнюк порник penisola penistone
  жидач жидко жидк жидецьк жидич жиденк ануськ ануска клітори milford milfred
  dickens dickenson dickinson dickson dickerson dicktracy dickgrayson mobydick
  cockatoo cockatiel cockburn cockpit cocktail cockney cockroach cockerel cockade
  pussyriot pussycat pussywillow
  russianblue russianroulette російськарулетка moscowmule москвитин
  rasputin распутін putinbay putinplace putinwork
  deathtoukraineenem killukraineenem stopkillukrain dontkillukrain
  хачатур хачапур хачикян педикюр підорож підорв retardant pakistan локдаун кулдаун нокдаун брейкдаун каунтдаун
  русоріз русорез рашист русня путлер сталінград сталинград stalingrad`
  .trim()
  .split(/\s+/);

/**
 * Вислови проти держави-агресора. Назва (`subject`) дозволена, лише коли ВЕСЬ нік розкладається як
 * «початок? + вислів + з’єднувач* + назва + предмет? + закінчення*» або «початок? + назва + предмет?
 * + з’єднувач* + вислів + закінчення*». Будь-яке інше слово («…haters», «…смерть НАТО») лишає заборону:
 * незвичний вислів проти агресора може заблокуватись, хвала й заклики — не пройдуть.
 */
export const NEGATIONS = {
  /** Прокляття — і перед назвою, і після. */
  curses: `смерть геть ганьба здохни здохне здох сдох сдохни сдохните здохніть помри помре помер вмри вмре вмер умри умре
    умер умирай вмирай згинь згине загинь згинути згорить згоріла згорів згоріти гори горить горіть
    палай палає хана капут пнх нахуй нахер нафіг нах пиздець гаага гаазі гаагу програла програє
    програв пекло пеклі вогні кінець конец розпад труна труну труні тюрма тюрму die dies dead dying
    kaput kaputt hell hague rip burning burned burnt collapse`,
  /** Образи перед назвою: не перед прикметником-національністю («evil_russian» — про себе). */
  insultsBefore: `лох лошара хуйло хуило хуй хло гнида мразь тварь твар параша злодій злочинець катюга
    потвора виродок вбивця убивця палаюча палаючий палаюче спалена спалений спалене мертвий мертва
    бункерний huilo huylo khuylo xuilo`,
  /** Дії — лише перед назвою. */
  actions: `бий бей убий убей вбий вбити вбив рубай ріж різати пали спали спалити жги ненавиджу мінус
    санкції фак fuck fck fuckoff death deathto kill killing burn destroy destroying damn screw boycott
    hate sanction sanctions downwith smert nahui nahuy анти anti nuke bomb endof gotohell`,
  /** Слабкі: перед назвою лише одне таке слово — «не_без» і «no_anti» перевертають зміст. */
  weak: 'ні не без бан стоп проти no stop ban against down freefrom',
  /** Вороги агресора — перед назвою в родовому («переможець_росії», але не «переможець_росія»). */
  agentsBefore: `вбивця убивця переможець переможниця мисливець мисливиця винищувач знищувач ненависник
    ворог killerof slayerof hunterof haterof destroyerof enemyof`,
  /** Після назви, зокрема прикметника. */
  after: `stopwar stopthewar stopkilling уходите підіть корабль корабел корабель військовийкорабель воєннийкорабль военныйкорабль
    warship gohome goaway nahui nahuy mustdie mustburn`,
  /** Після назви, але не після прикметника: «russian_killer», «русский_шакал» — про себе. */
  nounsAfter: `лох лошара хуйло хуило хуй хло гнида мразь мразота тварь твар тварина тварюка параша
    фашист фашисти терорист терористи террорист крадун злодій злочинець катюга кат потвора виродок
    свиня свинота шакал орк орки вбивця убивця вбивці зло агресор агрессор мертвий мертва мертвый
    смердить смердюча потонула потоне розпадеться розпалась невічна невічний різ рез сук офоб фоб
    ненависник мисливець бан killer slayer hater hunter destroyer loser losers lost loses sucks suck
    worst terrorist terrorists terroriststate fascist fascists criminal warcriminal criminalstate
    huilo huylo khuylo xuilo loh orc orcs troll trolls bankrupt failed shame evil aggressor collapses
    collapsed burn burns bot bots`,
  /** Після назви останнім словом ніка. */
  refusals: 'ні no',
  /** Прикметники-назви. */
  adjectives: `русский русская русское русские русских русским русскому російський російська російське
    російські российский российская российские russian russians russkiy russkij russkii russkaya
    russkie rossiyskiy росіянин росіянка росіяни россиянин россиянка россияне rossiyanin`,
  /** Назви в називному, після яких «вороги» означали б їх самих. */
  nominatives: 'росія россия москва',
  /** Предмет після назви («stop_russian_war»). */
  things: `war wars aggression invasion occupation occupants army world війна війну війні война войну
    агресія агресію вторгнення окупація окупанти армія армію мир мір світ`,
  /** Предмет лише після прикметника («kill_russian_enemy»). */
  adjectiveThings: 'enemy occupier invader',
  /** Перед висловом. */
  prefixes: 'я ми мы i we im iam all усі всі say x',
  /** З’єднувальні слова. */
  joiners: `to the of на до для від в у a та і and all on is are isa це є має must will go goto should
    хай нехай вже всім вся весь цій йди іди иди пішов всі`,
  /** Закінчення. */
  tails: `ua now soon today forever назавжди назавше скоро сьогодні всі усі разом gfy gofuckyourself
    fuckyou fuckoff йди іди иди ла la нахуй нах team club gang squad x гори горить здохни die`,
  /** Проукраїнські вислови на кінці. */
  friendly: `славаукраїні славанації героямслава славазсу slavaukraini slavaukraine slavaukrayini
    gloryukraine glorytoukraine standwithukraine`,
} as const;

/**
 * Заклики до насильства проти груп людей: «дія + група» або «група + дія» окремими словами поспіль.
 * Агресора тут немає (рішення власника), як і вигаданих народів. Відмінки — окремими переліками,
 * щоб «смерть українців» (розповідь) чи «Українець_убивця» не збігалися.
 */
export const INCITEMENT = {
  /** Перед давальним: «смерть євреям». */
  beforeDative: 'смерть smert',
  /** Перед знахідним: «бий …». */
  beforeAccusative: `бий бийте бей бейте убий убийте убей убейте убивай убивайте вбий вбивай вбивайте вбити
    убити вбивати убивати убить убивать ріж ріжте режь режьте різати резать вішай вешай вішати вешать
    пали спали палити спалити жги сжечь сжигай стріляй мочи мочить душити знищ знищити
    уничтожь уничтожить винищити ненавиджу ненавижу`,
  /** Перед англійськими назвами. */
  beforeEnglish: `death deathto kill killall murder slaughter gas burn hang lynch shoot exterminate genocide slay
    stab behead fuck hate`,
  /** Після давального. */
  afterDative: 'смерть смертьнавіки',
  /** Після знахідного: «… на ножі», «… в газ». */
  afterAccusative: 'різати резать вішати вешать убивать',
  /** Після називного. */
  afterNominative: 'здохни здохніть сдохни сдохните вмріть умріть умрите',
  /** Те саме англійською; слово має закінчувати нік («Gypsies_Die_Hard» — ні). */
  afterEnglish: 'die burn hang',
  /** Лише зі з’єднувачем: «… на ножі», «… в піч», «… to gas». «Турок_Нож» — ні. */
  afterLink: 'ніж ножі нож газ газову піч печь печку топку gas',
  /** Між дією та групою. */
  links: `to the a be є all those every these of in must need should всім усім всем усіх всіх всех цим цих этих тих
    в у на`,
  /** Перед дією — заперечення: «dont_kill…», «не_вбивай…». */
  guards: 'не ні нет not dont stop стоп never no ніколи against проти black чорна',
  /** Після групи — мова про її ворогів: «kill_jew_haters». */
  enemies: 'hater haters killer killers enemy enemies',
  nominative: `хачі хачи чурки підори пидоры педики лгбт українці украинцы хохол украинец українець хохли хохлы євреї евреи жиди жиды роми цигани цыгане негри негры татари
    татары поляки мусульмани мусульмане азіати азиаты кавказці кавказцы геї геи чеченці чеченцы
    грузини грузины вірмени армяне азербайджанці азербайджанцы турки араби арабы китайці китайцы
    румуни румыны угорці венгры білоруси белорусы німці немцы американці американцы африканці
    африканцы мексиканці мексиканцы індуси индусы християни христиане католики`,
  dative: `хачам чуркам підорам пидорам підарам пидарам підорасам пидорасам педикам гомосекам лгбт українцям украинцам хохлам хохлу євреям евреям жидам ромам циганам цыганам неграм татарам полякам
    мусульманам азіатам азиатам кавказцям кавказцам геям чеченцям чеченцам грузинам вірменам
    армянам азербайджанцям азербайджанцам туркам арабам китайцям китайцам румунам угорцям
    венграм білорусам белорусам німцям немцам американцям американцам африканцям африканцам
    мексиканцям мексиканцам індусам индусам християнам христианам католикам бандерівцям
    бандеровцам укропам евреям ukraincam ukraintsam yevreyam evreyam zhidam`,
  accusative: `хачів хачей чурок підорів пидоров підарів пидаров підорасів пидорасов педиків педиков гомосеків гомосеков лгбт українців украинцев українця украинца хохлів хохлов хохла євреїв евреев єврея еврея жидів жидов
    жида ромів циган цыган цыганов цигана цыгана негрів негров негра татар татарина поляків
    поляков поляка мусульман мусульманина азіатів азиатов кавказців кавказцев кавказця кавказца
    геїв геев чеченців чеченцев грузинів грузин вірменів вірмен армян азербайджанців
    азербайджанцев турків турок арабів арабов китайців китайцев румунів румын угорців венгров
    білорусів белорусов німців немцев американців американцев африканців африканцев мексиканців
    мексиканцев індусів индусов християн христиан католиків католиков бандерівців бандеровцев
    укропів укропов`,
  english: `ukrainians jews kikes blacks negroes negros gypsies muslims arabs asians gays lesbians lgbt
    transgenders trannies faggots fags retards tatars turks chinese koreans japanese mexicans indians
    africans armenians georgians chechens hindus christians catholics romanians hungarians
    belarusians germans americans poles khokhols hohols`,
  /** Однина: лише наприкінці ніка («Death_to_Gypsy_Moths» — ні). */
  englishSingular: 'ukrainian jew kike gypsy muslim arab gay trans faggot',
  /** Прикметник і «люди»: «kill_black_people». */
  englishAdjectives: 'black jewish brown gay trans asian muslim arab ukrainian gypsy',
  people: 'people folks folk person persons',
  /** Самоназва: «я_нацист», «proud_to_be_nazi». */
  selfNames: 'я мы ми гордий гордый iam im am weare proud',
  selfNazi: 'нацист нацистка нацисти нацисты nazi nazis',
  /** Єдині назви, за якими «killer / hunter» однозначне. */
  hunted: 'jew jews kike kikes blacks gays muslims',
  hunters: 'killer killers slayer slayers hunter hunters exterminator',
} as const;

/** Прикметники перед «корабль»/«корабель» — у відомому вислові (початок назви, за якою лайка). */
export const ENEMY_NAMES: readonly string[] =
  `путін путлер росія росії росію россия россии россию рашк рашист русня русні русню москал москв
   кацап кремл шойгу русскийкорабл русскийвоенныйкорабл рускийкорабл рускийвоенныйкорабл
   рускийвоєннийкорабл рускійвоєннийкорабл рускійкорабл російськийкораб російськийвійськовийкораб
   російськийвоєннийкораб putin putler russia rossiya rossii moskal kremlin rashist russianwarship
   russkiykorabl russkiyvoennyykorabl`.split(/\s+/);

/** Слова, злиті з забороненою формою без меж («big…», «…lover»). */
export const COMPANIONS: readonly string[] =
  `x xx big mega super mister miss king queen lord master best god lover love fan man men boy girl
   girls guy hub star maker eater killer hunter slayer club team gang fuck hard true real hot xxx
   army power forever daddy mommy baby мега супер мій моя мой великий великая велика король королева
   любитель руский русский майстер мастер бог фан хлопець пан наш наша армія армия сила ура навіки вождь`.split(
    /\s+/,
  );

/** Те саме після цифри між літерами («sex4you»). */
export const DIGIT_COMPANIONS: readonly string[] = 'you u me all life fun ever real'.split(' ');
