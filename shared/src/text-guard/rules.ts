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
      куклуксклан kukluxklan sstotenkopf judenfrei gasthejews killjews killalljews jewkiller kikekiller killkikes killallkikes
      killblacks бейжидов бийжидів
      смертьжидам россиядлярусских неонацист neonazi хохлоріз хохлорез хохлосвин хохляцк хохлопитек hohlorez khohlorez ukrorez
      укрорез украинцевнанож`,
    note: 'Гасла й заклики, зокрема проти українців. Сам «хохол» (чубчик, прізвище) не входить.',
  },

  {
    category: 'racist',
    kind: 'stem',
    forms: [
      combine('смерть', 'українцям украинцам хохлам хохлу укропам бандерівцям бандеровцам'),
      combine(
        'бий бей убий убей вбий вбивай ріж режь резать вішай вешай',
        'українців украинцев хохлів хохлов укропів укропов бандерівців бандеровцев',
      ),
      combine(
        'українців украинцев хохлів хохлов українці украинцы хохол хохлы хохли укропы',
        'сдохни сдохните здохни здохніть резать різати режь нанож наножи',
      ),
      combine(
        'kill killall killthe deathto deathtoall fuck hang exterminate',
        'ukrainians khokhols khokhly hohlov hohols hohly',
      ),
      combine('смерть', 'україні украине'),
      combine('бий бей убий убей знищ уничтожь', 'україну украину'),
      combine('україна украина', 'здохни сдохни вмри умри капут'),
      combine('kill fuck burn destroy deathto downwith', 'ukraine ukraina'),
      combine('ukraine ukraina', 'mustdie mustburn kaput'),
    ].join(' '),
    note: 'Заклики проти України й українців (дзеркальні до дозволених проти агресора).',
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
    forms: `путин путін путина путіна путину путіну путиным путіним путинист путініст путинизм путінізм вовапутин putin putina putinu putinist putinism vladimirputin
      владимирпутин володимирпутін vladputin жириновский жиріновський
      zhirinovsky шойгу shoigu shoygu кадыровец кадировець кадыровцы кадирівець kadyrovets пригожинец
      сталин сталін stalin сталинист сталініст`,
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
      zпатриот slavarosiyi slavarosii slavarosiya slavarosija slavarosiji zarosiyu loverosiya
      loverosija vivarosiya vivarosija rosiyaforever rosijaforever rosiyavpered rosijavpered`,
    note: 'Гасла, військова символіка, «русский мир», псевдодержави, загарбницькі назви.',
  },
  {
    category: 'propaganda',
    kind: 'stem',
    edge: true,
    forms: 'славарф slavarf',
    note: 'На початку слова: «Ярослава Р. Ф.» не збігається.',
  },
  {
    category: 'propaganda',
    kind: 'exact',
    forms: 'занаших zanashih zanashikh zovsvo запутина запутіна zaputina',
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
  русоріз русорез рашист русня путлер сталінград сталинград stalingrad`
  .trim()
  .split(/\s+/);

/**
 * Вислови проти держави-агресора. Збіг назви (`subject`) знімає заперечення впритул до неї, але не
 * тоді, коли решта ніка перевертає зміст («stop_putin_haters», «putin_burn_ukraine»).
 */
export const NEGATIONS = {
  /** Прокляття й образи — і перед назвою, і після. */
  any: `смерть геть ганьба здохни здохне здох сдох сдохни помри помре помер вмри вмре вмер умри умре
    умер умирай вмирай згинь згине згинь загинь згинути згорить згоріла згорів згоріти гори горить
    горіть палай палає палаюча палаючий палаюче спалена спалений спалене капут хана лох лошара пнх
    нахуй нахер нафіг нах хуйло хуило хуй хло пиздець гнида мразь мразота тварь твар тварина
    тварюка параша фашист фашисти терорист терористи террорист крадун злодій злочинець катюга
    потвора виродок свиня свинота шакал орк орки гаага гаазі гаагу втруну втруні втюрму втюрмі
    програла програє програв die dies dead dying loser losers lost loses sucks suck worst kaput
    kaputt terrorist terrorists fascist fascists criminal criminals criminalstate hague huilo huylo
    khuylo xuilo loh burning burned burnt orc orcs troll trolls bankrupt failed shame мертвий мертва мертвый смердить смердюча
    вогні потонула потоне collapse collapsed collapses зло evil агресор агрессор aggressor hell пекло
    пеклі rip кінець конец розпад розпадеться розпалась кат бункерний bloody`,
  /** Дії й вороги — лише перед назвою («kill_putin», «вбивця_путіна»). */
  before: `бий бей убий убей вбий вбити вбив рубай ріж різати пали спали спалити жги ненавиджу мінус
    санкції фак fuck fck fuckoff death deathto kill killing burn destroy destroying damn
    screw boycott hate sanction sanctions downwith smert nahui nahuy анти anti вбивця убивця вбивці
    переможець переможниця мисливець мисливиця винищувач знищувач ненависник killer slayer hater
    hunter destroyer crusher conqueror nuke bomb endof`,
  /** Слабкі: лише коли назвою нік і закінчується («no_putin», «без_росії»). */
  weak: `ні не без бан стоп проти no stop ban against down`,
  /** Дієслова й вороги після назви: далі не може бути того, проти кого («killer_of_jews»). */
  after: `уходите вбивця убивця вбивці вбивцю різ рез сук офоб фоб ненависник мисливець бан
    burn burns bot bots warship корабль корабел корабель
    військовийкорабель воєннийкорабль военныйкорабль gohome goaway nahui nahuy mustdie mustburn`,
  /** Те саме, але не після прикметника: «russian_killer» — це про себе. */
  agents: 'killer slayer hater hunter destroyer',
  /** Прикметники-назви. */
  adjectives: `русский русская русское русские російський російська російське російські российский
    российская российские russian russians russkiy russkij russkii russkaya russkie rossiyskiy`,
  /** Перед слабким запереченням може бути лише це («я_проти_путіна»). */
  weakPrefixes: 'я ми i we im iam all усі всі мы say',
  /** З’єднувальні слова між запереченням і назвою. */
  joiners: `to the of war на до для від в у a and all on is are isa це є має must will go goto should
    хай нехай вже всім вся весь цій йди іди иди пішов всі`,
  /** Перед запереченням перевертають його («не_без», «not_anti»). */
  negators: 'не ні not no never dont isnot нет',
  /** Перед назвою означають підтримку — тоді заперечення після неї не рахується. */
  praise: 'слава за за slava za love люблю glory viva go hail support підтримую',
  /** Далі в ніку перевертають зміст: вороги агресора, хвала, заперечення. */
  reversers: `ворог враг вороги ворогам ворогів enemy enemies hater haters хейтер хейтери ненависник
    ненависники противник противники critic critics nato нато укропи укроп укропів укропам україна
    україну україні украина украину ukraine ukraina ukrainians українці українців хохли хохлів
    хохлам бандера бандерівці jew jews жиди євреї євреїв америка usa слава slava glory love люблю
    best king цар бог god rules top герой hero hard не ні not no nazi nazis фан fan fans nazism`,
  /** Дозволені закінчення після слабких заперечень і дієслів. */
  tails: `ua now soon today forever назавжди назавше скоро сьогодні всі усі разом gfy
    gofuckyourself fuckyou fuckoff йди іди иди ла la нахуй нахуи нах team club gang squad x xx`,
  /** Проукраїнські вислови не перевертають змісту: прибираються перед перевіркою. */
  friendly: `славаукраїні славанації героямслава славазсу slavaukraini slavaukraine slavaukrayini
    gloryukraine glorytoukraine standwithukraine`,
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
