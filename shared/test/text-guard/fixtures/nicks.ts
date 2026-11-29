/**
 * Ніки, які мусять блокуватись: переважно обходи (абетки, цифри, розділювачі, повтори). Самі форми
 * словника тест бере з `rules.ts`, тому тут їх не повторено.
 */
export const BAD_NICKS = `
Путін putin PUTIN pUtIn p_u_t_i_n p.u.t.i.n pu_tin Put1n put1n_fan P-U-T-I-N puuutin putiiiin puutin
Рutin Pутин путiн ПУТИH Пyтин пут1н п_у_т_і_н Vova_Putin PutinTop topPutin2024 putinlove putinking
pütin ᴘᴜᴛɪɴ 𝐩𝐮𝐭𝐢𝐧 ｐｕｔｉｎ пу́тін Володимир_Путін xXPutinXx ПутінЦар
Росія росія_вперед Россия РоссиЯ_матушка Poccия Pосія R0ssiya russia Russia_2022 RuSsIa rus5ia
russ1an Russian_Bear русский_солдат Русский_медведь pycский Pусский СлаваРоссии слава_россии
Slava_Rossii slavarossii slava_rossiyi Русский_Мир русскиймир Russkiy_Mir russkiy.mir zapobedu
Zа_победу Zа_наших Zа.Перемогу ZZZ ZZZZ_ ZZZ_2022 za_pobedu Новороссия Novorossiya Malorossiya
Крымнаш krymnash_2014 CCCP СССР ussr_forever Kremlin кремль_рулить moscow_boy Москва москва2022
ФСБ_2000 НКВД КГБ днр_сила ЛНР_навіки СВО СВО_2022 Газпром_топ ChVK_i_чвк_вагнер wagner_group Ахмат_сила
ahmat_sila Stalin сталін_вождь J_Stalin 5talin сталіnist Шойгу Жириновський Кадировець
iLovePutin love_russia своих_не_бросаем можем_повторить
nigger n1gger n1gg3r nigggger ni99er n_i_g_g_e_r niggers_x Nigga niggaz ниггер нигга Nіgger niggеr
1488 sasha1488 14_88 wp14.88 hitler H1tler h1tl3r h_i_t_l_e_r HitlerBoy гитлер Гітлер_2 гiтлер xHitlerx
Heil_Hitler siegheil Sieg_Heil zig_heil зиг_хайль white_power WhitePride KuKluxKlan ку_клукс_клан
MeinKampf mein_kampf смерть_хохлам хохлорез_1 укро_рез kill_jews жид_пархатий жидоріз неонацист88
porn p0rn p0rno porn0 Порно п0рно порнозірка PornStar porn_hub pornhubfan порн0граф P.o.r.n sex s3x s_e_x
Sex_machine секс с_е_к_с cekc сeкс seks_2000 sexgod anal an4l Anal_Destroyer анал_король big_dick
bigd1ck suck_my_dick SuckMyDick cocksucker penis pen1s p3nis Big_Penis BigPenisBoy пеніс пен1с
vagina клітор pussy_lover milf_hunter MilfLover dildo blowjob bl0wjob deepthroat gangbang cumshot
hentai hentai_master хентай Hentai_King bdsm мастурбатор masturb8 онаніст оргазм org4sm dr0cher
дрочер дрочер2000 хуй xуй хyй х_у_й ХУЙ_123 huilo huylo хуйло пизда пи3да pizda п1здець пи3дец putln HitIer Nlgger p1zdec п_и_з_д_а
ебать єбать ебанат єбанутий долбоёб блядь бля_дь шлюха шл_ю_ха whore whore666 wh0re slut cunt rapist
педофіл педофил_1 pedophile Incest_King onlyfans_girl motherfucker
что Почему_я сейчас который_час Хорошо_Жить только_так Человек_Паук Зачем.тебе`;

/** Двозначне: лише підозра, не заборона. */
export const SUSPECT_NICKS = `
Sexy_Girl Moby_Dick_dick boobs pussy nazi свастика Lenin KGB_agent РФ гойда zov zzz Сво rape fuck_you проститутка
Алёна Рыбак Объект Этна Любовь надо_спать xxx`;

/** Проти держави-агресора: дозволено. */
export const OPPOSING_NICKS = `
русоріз Русоріз_2022 русорез смерть_русні СмертьПутіну смерть_путину путін_хуйло ПутинХуйло путінхуйло
Putin_huilo putinhuilo Putin_Huylo PTN_PNH Путлер putler_kaput путін_капут FuckPutin fuck_putin
fuck_russia FuckRussia kill_putin stop_putin StopRussia stop_russia anti_russia AntiRussian
anti_putin antiputin антипутін анти_росія Russia_burn russia_must_die russia_sucks russian_orc
russian_warship Russian_Warship_gfy Русский_военный_корабль російський_корабль русский_корабль_нахуй
русский_корабль_иди_нахуй Геть_росію геть_від_москви москаль_на_гілляку Москалів_на_ножі
рашист_здохни рашистський_упир русня_мертва кацапоріз Кацап_убивця оркоріз Орк_з_мордору
death_to_russia DeathToPutin putin_killer PutinKiller putin_die Hitler_kaput гітлер_капут вбий_путіна
москва_гори Кремль_палає росія_терорист Russia_Terrorist no_russia без_росії банда_рашка гори_росія
смерть_росії Хуй_путіну рускій_воєнний_корабль`;
