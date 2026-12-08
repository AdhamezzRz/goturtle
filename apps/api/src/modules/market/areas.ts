/**
 * Study areas: where an order goes on the market map.
 *
 * Greater Cairo (Cairo, Giza, Qalyubia) is split into ~23 study areas grouped
 * in 7 clusters, each with a centroid and the GoTurtle network zone that serves
 * it. Elsewhere the governorate is the area (Alexandria is its own cluster, the
 * rest are "other governorates").
 *
 * The keyword dictionary is a TypeScript port of the coordinator's zones.py,
 * cleaned up (normalised once, ambiguous bare words made specific) and extended
 * with English / franco spellings.
 */

export type ClusterKey =
  | 'east-new-cairo' | 'nasr-heliopolis' | 'qalyubia' | 'south-cairo' | 'central-cairo' | 'west' | 'inner-giza'
  | 'alexandria' | 'other-governorates' | 'unknown';

export interface ClusterDef {
  key: ClusterKey;
  nameAr: string;
  nameEn: string;
  /** Ease of operating it from one hub, 1..5 (judgement: 5 = compact, next to an existing hub; 1 = another city, no hub). */
  ease: number;
}

export const CLUSTERS: ClusterDef[] = [
  { key: 'east-new-cairo', nameAr: 'شرق القاهرة الجديدة', nameEn: 'East New Cairo', ease: 3.5 },
  { key: 'west', nameAr: 'غرب (أكتوبر وزايد)', nameEn: 'West (October & Zayed)', ease: 3 },
  { key: 'nasr-heliopolis', nameAr: 'مدينة نصر ومصر الجديدة', nameEn: 'Nasr City & Heliopolis', ease: 5 },
  { key: 'inner-giza', nameAr: 'الجيزة الداخلية', nameEn: 'Inner Giza', ease: 3.5 },
  { key: 'central-cairo', nameAr: 'وسط القاهرة', nameEn: 'Central Cairo', ease: 4 },
  { key: 'south-cairo', nameAr: 'جنوب القاهرة', nameEn: 'South Cairo', ease: 4 },
  { key: 'qalyubia', nameAr: 'القليوبية', nameEn: 'Qalyubia', ease: 3 },
  { key: 'alexandria', nameAr: 'الإسكندرية', nameEn: 'Alexandria', ease: 1.5 },
  { key: 'other-governorates', nameAr: 'محافظات أخرى', nameEn: 'Other governorates', ease: 1 },
  { key: 'unknown', nameAr: 'غير محدد', nameEn: 'Area unknown', ease: 1 },
];
export const CLUSTER_BY_KEY = new Map(CLUSTERS.map((c) => [c.key, c]));

export interface AreaDef {
  key: string;
  nameAr: string;
  nameEn: string;
  cluster: ClusterKey;
  lat: number;
  lng: number;
  /** GoTurtle network zone that serves the area (apps/api/src/db/cairo.ts). */
  zone: string | null;
  /** Core of its cluster (phase 1a when the cluster is recommended), otherwise a satellite (1b). */
  core: boolean;
  kind: 'area' | 'governorate' | 'unknown';
  keywords: string[];
}

// ------------------------------------------------------------------ normalisation

const AR_DIGITS = '٠١٢٣٤٥٦٧٨٩';
const FA_DIGITS = '۰۱۲۳۴۵۶۷۸۹';

/** Same normalisation as zones.py: lower case, one alef, ه for ة, ي for ى, no tashkeel/tatweel, Latin digits, single spaces. */
export function normAr(input: unknown): string {
  if (input === null || input === undefined) return '';
  let s = String(input).toLowerCase();
  s = s.replace(/[أإآٱ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي').replace(/ؤ/g, 'و').replace(/ئ/g, 'ي');
  s = s.replace(/[ً-ْـ]/g, '');
  s = s.replace(/[٠-٩]/g, (d) => String(AR_DIGITS.indexOf(d))).replace(/[۰-۹]/g, (d) => String(FA_DIGITS.indexOf(d)));
  return s.replace(/\s+/g, ' ').trim();
}

// ------------------------------------------------------------------ Greater Cairo dictionary (order matters: specific first)

const A = (key: string, nameAr: string, nameEn: string, cluster: ClusterKey, lat: number, lng: number, zone: string | null, core: boolean, keywords: string[]): AreaDef =>
  ({ key, nameAr, nameEn, cluster, lat, lng, zone, core, kind: 'area', keywords });

export const GC_AREAS: AreaDef[] = [
  A('madinaty', 'مدينتي', 'Madinaty', 'east-new-cairo', 30.092, 31.640, 'NCAI-REHAB', true, ['مدينتي', 'madinaty', 'madinty', 'madianty', 'madenty', 'madinati']),
  A('rehab', 'الرحاب', 'Rehab', 'east-new-cairo', 30.062, 31.494, 'NCAI-REHAB', true, ['الرحاب', 'rehab']),
  A('shorouk', 'الشروق', 'Shorouk', 'east-new-cairo', 30.142, 31.610, 'NCAI-SHOROUK', false, ['الشروق', 'shorouk', 'sherouk', 'shrouk', 'el shorok', 'shorok', 'shorouq']),
  A('badr', 'بدر', 'Badr', 'east-new-cairo', 30.140, 31.735, 'NCAI-SHOROUK', false, ['مدينه بدر', 'badr city', 'بدر']),
  A('obour', 'العبور', 'Obour', 'east-new-cairo', 30.200, 31.470, 'CAI-SALAM', false, ['العبور', 'obour', 'oubor', 'oboor']),
  A('new-capital', 'المستقبل / العاصمة الإدارية', 'Mostakbal & New Capital', 'east-new-cairo', 30.030, 31.700, 'NCAI-CAPITAL', false, ['مستقبل سيتي', 'mostakbal', 'العاصمه الاداريه', 'new capital', 'administrative capital', 'هايد بارك']),
  A('fifth-settlement', 'التجمع الخامس', 'Fifth Settlement', 'east-new-cairo', 30.010, 31.465, 'NCAI-TAGAMOA', true, ['التجمع', 'تجمع', 'tagmo', 'tagamo3', 'tgamo', 'tagamoa', 'tagamo', 'tagam', 'diplomat', 'الدبلوماسيين', 'الدبلوماسين', 'golden gates', 'ارابيسك', 'arabesque', 'moon valley', 'koronf', 'الكرنفل', 'القرنفل', 'coronfil', 'acacia', 'اكاسيا', 'layan', 'yasmin', 'yasmeen', 'ياسمين', 'zizinia', 'katamya', 'katameya', 'kattameya', 'القطاميه', 'gardenia', 'new cairo', 'fifth settlement', '5th settlement', 'first settlement', 'third settlement', 'القاهره الجديده', 'التسعين', 'اللوتس', 'lotus', 'النرجس', 'narges', 'الياسمين', 'البنفسج', 'banafseg', 'الاندلس', 'بيت الوطن', 'ميفيدا', 'mivida', 'hyde park', 'mountain view', 'ماونتن فيو', 'choueifat', 'الشويفات', 'جولدن سكوير', 'south academy', 'جنوب الاكاديميه', 'north 90', 'south 90', 'point 90', 'بوينت 90', 'فيفث سكوير', 'الحي الخامس', 'دار مصر', 'الزهراء الجديده', 'جاردينيا', 'waterway', 'ليان', 'اللايان', 'cairo festival', 'كايرو فستيفال', 'غرب الجولف', 'west golf', 'ارابيلا', 'مارفيل', 'ابو الهول التجمع']),
  A('nasr-city', 'مدينة نصر', 'Nasr City', 'nasr-heliopolis', 30.056, 31.344, 'CAI-NASR', true, ['مدينه نصر', 'zahraa madinet', 'zahraa madenit', 'madinet nasr', 'madint nasr', 'nasr city', 'nasrcity', 'nasr', 'مدينه الفردوس', 'الفردوس', 'مساكن الزبط', 'zobbat', 'عباس العقاد', 'abbas el akkad', 'مكرم عبيد', 'makram ebeid', 'الحي العاشر', 'الحي السابع', 'الحي الثامن', 'الحي السادس مدينه', 'زهراء مدينه نصر', 'مصطفي النحاس', 'الطيران', 'حسن المامون', 'الوفاء والامل', 'سيتي ستارز', 'city stars', 'رابعه', 'المنطقه الاولي', 'الحي الحادي عشر', 'التبه', 'عزبه الهجانه', 'ذاكر حسين', 'احمد فخري', 'الواحه مدينه', 'جاردينيا سيتي', 'اول مكرم', 'يوسف عباس']),
  A('heliopolis', 'مصر الجديدة', 'Heliopolis', 'nasr-heliopolis', 30.096, 31.330, 'CAI-HELIO', true, ['مصر الجديده', 'masr el gdeda', 'masr el gdida', 'masr elgdyda', 'masr elgedida', 'masr el gedida', 'masr elgdida', 'misr el gedida', 'heliopolis', 'هليوبوليس', 'ard elgolf', 'ard el golf', 'ارض الجولف', 'mansheya el bakry', 'منشيه البكري', 'البكري', 'bakry', 'ismail el fangary', 'الكوربه', 'korba', 'روكسي', 'roxy', 'ميدان الحجاز', 'الحجاز', 'سانت فاتيما', 'النزهه', 'nozha', 'شيراتون', 'sheraton', 'الماظه', 'almaza', 'ميدان تريومف', 'triumph', 'الميرغني', 'الثوره', 'هارون', 'الجولف', 'صلاح سالم', 'جسر السويس', 'gesr el suez', 'الف مسكن', 'maskan']),
  A('shubra-kheima', 'شبرا الخيمة والقليوبية القريبة', 'Shubra El Kheima & near Qalyubia', 'qalyubia', 30.135, 31.250, 'SHB-KHEIMA', true, ['شبرا الخيمه', 'shubra el kheima', 'shubra elkheima', 'shobra elkhima', 'الخصوص', 'khosos', 'elkhosos', 'قليوب', 'qalyub', 'الخانكه', 'khanka', 'سرياقوس', 'القناطر', 'بهتيم', 'bahteem', 'مسطرد', 'المنطقه الصناعيه شبرا']),
  A('banha', 'بنها وباقي القليوبية', 'Banha & rest of Qalyubia', 'qalyubia', 30.466, 31.185, null, false, ['بنها', 'banha', 'benha', 'طوخ', 'كفر شكر', 'شبين القناطر', 'القلج', 'qalag']),
  A('ain-shams', 'عين شمس والمطرية والمرج', 'Ain Shams, Matariya & Marg', 'nasr-heliopolis', 30.135, 31.320, 'CAI-ABBAS', false, ['عين شمس', 'ain shams', 'ein shams', 'المطريه', 'matareya', 'matariya', 'المرج', 'el marg', 'الزيتون', 'zeitoun', 'zaitoun', 'حدايق القبه', 'حدائق القبه', 'hadayek el kobba', 'مدينه السلام', 'حي السلام', 'madinet el salam', 'النهضه', 'حلميه الزيتون', 'سراي القبه', 'الاميريه', 'كوبري القبه', 'العباسيه', 'abbasia', 'abbassia', 'الوايلي', 'غمره', 'الزاويه الحمراء', 'الشرابيه', 'عزبه النخل']),
  A('mokattam', 'المقطم', 'Mokattam', 'south-cairo', 30.012, 31.300, 'CAI-MOKATTAM', true, ['المقطم', 'mokattm', 'mokktam', 'mokatam', 'mokattam', 'moqattam', 'الهضبه الوسطي']),
  A('maadi', 'المعادي', 'Maadi', 'south-cairo', 29.960, 31.257, 'CAI-MAADI', true, ['المعادي', 'maadi', 'zahraa el maadi', 'زهراء المعادي', 'dar elsalam', 'dar el salam', 'دار السلام', 'دجله', 'degla', 'ثكنات المعادي', 'حدائق المعادي', 'اللاسلكي', 'laselky', 'صقر قريش', 'البساتين', 'كورنيش المعادي', 'الشطر']),
  A('helwan', 'حلوان', 'Helwan', 'south-cairo', 29.850, 31.330, 'CAI-HELWAN', false, ['حلوان', 'helwan', '15 مايو', '15th of may', 'المعصره', 'maasara', 'طره', 'التبين', 'عين حلوان', 'وادي حوف', 'حدائق حلوان']),
  A('shubra', 'شبرا', 'Shubra', 'central-cairo', 30.090, 31.245, 'CAI-SHUBRA', true, ['شبرا', 'shobra', 'shubra', 'shoubra', 'روض الفرج', 'rod el farag', 'الساحل', 'الخلفاوي']),
  A('downtown', 'وسط البلد والزمالك', 'Downtown & Zamalek', 'central-cairo', 30.047, 31.240, 'CAI-DOWNTOWN', true, ['وسط البلد', 'downtown', 'ramses', 'ramsis', 'رمسيس', 'ghamrah', 'ghamra', 'منيل الروضه', 'manyal', 'manial', 'المنيل', 'roda', 'mohamed fareed', 'abdel aziz fahmy', 'الزمالك', 'zamalek', 'جاردن سيتي', 'garden city', 'السيده زينب', 'عابدين', 'التحرير', 'بولاق ابو العلا', 'مصر القديمه', 'old cairo', 'الظاهر', 'باب الشعريه', 'الازبكيه', 'القصر العيني', 'المنيره', 'الجماليه', 'الدرب الاحمر', 'الخليفه', 'الفسطاط', 'fustat', 'باب اللوق', 'العتبه', 'الموسكي', 'طلعت حرب', 'قصر النيل', 'السيده عايشه', 'الامام الشافعي']),
  A('zayed', 'الشيخ زايد', 'Sheikh Zayed', 'west', 30.045, 30.985, 'OCT-ZAYED', true, ['الشيخ زايد', 'زايد', 'zayed', 'new giza', 'نيو جيزه', 'نيوجيزه', 'بيفرلي هيلز', 'beverly hills', 'الخمايل', 'khamayel', 'الربوه', 'جرين ريفيرا', 'اليجريا', 'allegria', 'كازا', 'سوديك', 'sodic', 'westown', 'بالم هيلز', 'palm hills', 'الحي ال16', 'زايد 2000', 'الكرمه', 'زايد ديونز', 'هايبر وان', 'hyper one', 'اركان', 'arkan']),
  A('october-gardens', 'حدائق أكتوبر', 'October Gardens', 'west', 29.925, 30.905, 'OCT-OCTOBER', false, ['حدائق اكتوبر', 'حدايق اكتوبر', 'hadayek october', 'hadaeq october', 'october gardens', 'دجله بالمز', 'اشجار سيتي', 'ابني بيتك']),
  A('october', 'السادس من أكتوبر', '6th of October', 'west', 29.965, 30.945, 'OCT-OCTOBER', true, ['اكتوبر', 'october', 'اوكتوبر', '6 اكتوبر', 'الحصري', 'hosary', 'الحي المتميز', 'جامعه مصر', 'دريم لاند', 'dreamland', 'dream land', 'الحي الاول', 'الحي الثاني', 'الحي الثالث', 'الحي الرابع', 'الحي الثاني عشر', 'مول العرب', 'mall of arabia', 'بيتشو', 'الاشجار', 'الواحات', 'جهينه', 'غرب سوميد', 'west somid', 'المحور المركزي', 'الحي السادس', 'التوسعات الشماليه', 'الشباب', 'البشاير', 'زهراء اكتوبر']),
  A('haram', 'الهرم وفيصل', 'Haram & Faisal', 'inner-giza', 29.995, 31.165, 'GIZ-GIZA', true, ['الهرم', 'alahram', 'al ahram', 'el ahram', 'hadayek al ahram', 'hadayek el ahram', 'مريوطيه', 'المريوطيه', 'mariouteya', 'maryouteya', 'faysal', 'haram', 'فيصل', 'faisal', 'feisal', 'الطالبيه', 'العمرانيه', 'omrania', 'حدائق الاهرام', 'حدايق الاهرام', 'اللبيني', 'المطبعه', 'نصر الدين', 'ترسا', 'الكوم الاخضر', 'العريش', 'الرمايه', 'المنيب', 'مشعل', 'كعبيش', 'العشرين', 'الطوابق', 'المنصوريه', 'سقاره', 'ابو النمرس', 'البدرشين', 'الحوامديه', 'شبرامنت', 'كرداسه', 'ابو رواش']),
  A('dokki', 'الدقي والمهندسين والعجوزة', 'Dokki, Mohandessin & Agouza', 'inner-giza', 30.050, 31.205, 'GIZ-MOHANDESSIN', true, ['الدقي', 'dokki', 'doqqi', 'dokky', 'المهندسين', 'mohandes', 'العجوزه', 'agouza', 'ميت عقبه', 'جامعه الدول', 'شهاب', 'ميدان لبنان', 'البطل احمد', 'التحرير الدقي', 'مصدق', 'المساحه', 'بين السرايات', 'ارض اللواء', 'الكيت كات', 'sphinx', 'سفنكس', 'احمد عرابي', 'وادي النيل']),
  A('imbaba', 'إمبابة والوراق وبولاق الدكرور', 'Imbaba, Warraq & Bulaq', 'inner-giza', 30.082, 31.205, 'GIZ-IMBABA', false, ['امبابه', 'imbaba', 'منشاه القناطر', 'الوراق', 'warraq', 'بولاق الدكرور', 'bulaq el dakrour', 'بولاق', 'boulaq', 'بشتيل', 'المنيره الغربيه', 'اوسيم', 'صفط اللبن', 'ناهيا', 'ميدان الجيزه', 'الجيزه ميدان', 'البحر الاعظم', 'ساقيه مكي', 'جزيره الدهب']),
];

const GC_NORMALISED = GC_AREAS.map((a) => ({ area: a, keys: [...new Set(a.keywords.map(normAr).filter((k) => k.length >= 3))] }));

/** zones.py `classify`: the first study area (dictionary order) whose keyword appears in the joined, normalised texts. */
export function classifyText(...texts: unknown[]): AreaDef | null {
  const t = texts.map(normAr).filter(Boolean).join(' ');
  if (!t) return null;
  for (const { area, keys } of GC_NORMALISED) {
    for (const k of keys) if (t.includes(k)) return area;
  }
  return null;
}

// ------------------------------------------------------------------ governorates (all 27, centroid = the capital city)

export interface GovernorateDef {
  code: string;
  nameAr: string;
  nameEn: string;
  lat: number;
  lng: number;
  greaterCairo: boolean;
  aliases: string[];
}

const G = (code: string, nameAr: string, nameEn: string, lat: number, lng: number, aliases: string[], greaterCairo = false): GovernorateDef =>
  ({ code, nameAr, nameEn, lat, lng, greaterCairo, aliases });

export const GOVERNORATES: GovernorateDef[] = [
  G('CAI', 'القاهرة', 'Cairo', 30.0444, 31.2357, ['cairo', 'al qahirah', 'el qahera', 'qahera'], true),
  G('GIZ', 'الجيزة', 'Giza', 30.0131, 31.2089, ['giza', 'al jizah', 'el giza', 'gizeh'], true),
  G('QAL', 'القليوبية', 'Qalyubia', 30.4660, 31.1848, ['qalyubia', 'qaliubiya', 'kalyubia', 'al qalyubiyah', 'qalyoubia'], true),
  G('ALX', 'الإسكندرية', 'Alexandria', 31.2001, 29.9187, ['alexandria', 'alex', 'al iskandariyah', 'اسكندريه']),
  G('DK', 'الدقهلية', 'Dakahlia', 31.0409, 31.3785, ['dakahlia', 'dakahleya', 'ad daqahliyah', 'mansoura']),
  G('SHR', 'الشرقية', 'Sharqia', 30.5877, 31.5020, ['sharqia', 'sharkia', 'ash sharqiyah', 'zagazig']),
  G('GH', 'الغربية', 'Gharbia', 30.7865, 31.0004, ['gharbia', 'gharbiya', 'al gharbiyah', 'tanta']),
  G('MNF', 'المنوفية', 'Monufia', 30.5526, 31.0108, ['monufia', 'menofia', 'menoufia', 'al minufiyah']),
  G('BH', 'البحيرة', 'Beheira', 31.0341, 30.4682, ['beheira', 'behira', 'al buhayrah', 'damanhour']),
  G('KFS', 'كفر الشيخ', 'Kafr El Sheikh', 31.1107, 30.9388, ['kafr el sheikh', 'kafr elsheikh', 'kafr ash shaykh']),
  G('DT', 'دمياط', 'Damietta', 31.4175, 31.8144, ['damietta', 'dumyat']),
  G('PTS', 'بورسعيد', 'Port Said', 31.2653, 32.3019, ['port said', 'portsaid', 'بور سعيد']),
  G('IS', 'الإسماعيلية', 'Ismailia', 30.5965, 32.2715, ['ismailia', 'al ismailiyah']),
  G('SUZ', 'السويس', 'Suez', 29.9668, 32.5498, ['suez', 'as suways']),
  G('FYM', 'الفيوم', 'Faiyum', 29.3084, 30.8428, ['faiyum', 'fayoum', 'fayum', 'al fayyum']),
  G('BNS', 'بني سويف', 'Beni Suef', 29.0661, 31.0994, ['beni suef', 'bani suwayf', 'beni sweif']),
  G('MN', 'المنيا', 'Minya', 28.0871, 30.7618, ['minya', 'menia', 'al minya']),
  G('AST', 'أسيوط', 'Asyut', 27.1783, 31.1859, ['asyut', 'assiut', 'assuit']),
  G('SHG', 'سوهاج', 'Sohag', 26.5591, 31.6957, ['sohag', 'suhaj']),
  G('KN', 'قنا', 'Qena', 26.1551, 32.7160, ['qena', 'qina', 'kena']),
  G('LX', 'الأقصر', 'Luxor', 25.6872, 32.6396, ['luxor', 'al uqsur']),
  G('ASN', 'أسوان', 'Aswan', 24.0889, 32.8998, ['aswan']),
  G('BA', 'البحر الأحمر', 'Red Sea', 27.2579, 33.8116, ['red sea', 'al bahr al ahmar', 'hurghada']),
  G('WAD', 'الوادي الجديد', 'New Valley', 25.4390, 30.5586, ['new valley', 'al wadi al jadid', 'kharga']),
  G('MT', 'مطروح', 'Matrouh', 31.3543, 27.2373, ['matrouh', 'matruh', 'marsa matrouh']),
  G('SIN', 'شمال سيناء', 'North Sinai', 31.1316, 33.7984, ['north sinai', 'shamal sina', 'arish']),
  G('JS', 'جنوب سيناء', 'South Sinai', 28.2410, 33.6222, ['south sinai', 'janub sina', 'sharm el sheikh']),
];

const GOV_LOOKUP = new Map<string, GovernorateDef>();
for (const g of GOVERNORATES) {
  for (const n of [g.nameAr, g.nameEn, g.code, ...g.aliases]) {
    GOV_LOOKUP.set(normAr(n), g);
    GOV_LOOKUP.set(normAr(n).replace(/^ال/, ''), g);
  }
}

export function governorateOf(raw: unknown): GovernorateDef | null {
  const n = normAr(raw).replace(/^(محافظه|governorate of)\s+/, '').replace(/\s+(governorate|gov)$/, '');
  if (!n) return null;
  return GOV_LOOKUP.get(n) ?? GOV_LOOKUP.get(n.replace(/^ال/, '')) ?? null;
}

export function governorateArea(g: GovernorateDef): AreaDef {
  return {
    key: `gov-${g.code.toLowerCase()}`, nameAr: g.nameAr, nameEn: g.nameEn, cluster: g.code === 'ALX' ? 'alexandria' : 'other-governorates',
    lat: g.lat, lng: g.lng, zone: null, core: true, kind: 'governorate', keywords: [],
  };
}

/** "Area unknown" bucket for a Greater Cairo governorate (or for no governorate at all). */
export function unknownArea(g: GovernorateDef | null): AreaDef {
  return {
    key: `unknown-${(g?.code ?? 'x').toLowerCase()}`,
    nameAr: g ? `غير محدد (${g.nameAr})` : 'غير محدد',
    nameEn: g ? `Area unknown (${g.nameEn})` : 'Area unknown',
    cluster: 'unknown', lat: g?.lat ?? 30.0444, lng: g?.lng ?? 31.2357, zone: null, core: false, kind: 'unknown', keywords: [],
  };
}

/** Network zone code → study area, for the detectZone fallback (zones seeded in apps/api/src/db/cairo.ts). */
export const NETWORK_ZONE_TO_AREA: Record<string, string> = {
  'CAI-NASR': 'nasr-city', 'CAI-HELIO': 'heliopolis', 'CAI-SHERATON': 'heliopolis', 'CAI-ABBAS': 'ain-shams', 'CAI-SALAM': 'ain-shams',
  'CAI-DOWNTOWN': 'downtown', 'CAI-ZAMALEK': 'downtown', 'CAI-OLDCAIRO': 'downtown', 'CAI-SHUBRA': 'shubra', 'CAI-MOKATTAM': 'mokattam',
  'CAI-MAADI': 'maadi', 'CAI-HELWAN': 'helwan', 'NCAI-TAGAMOA': 'fifth-settlement', 'NCAI-FIRST': 'fifth-settlement', 'NCAI-REHAB': 'rehab',
  'NCAI-SHOROUK': 'shorouk', 'NCAI-CAPITAL': 'new-capital', 'GIZ-MOHANDESSIN': 'dokki', 'GIZ-DOKKI': 'dokki', 'GIZ-GIZA': 'haram',
  'GIZ-IMBABA': 'imbaba', 'GIZ-HADAYEK': 'haram', 'OCT-OCTOBER': 'october', 'OCT-ZAYED': 'zayed', 'SHB-KHEIMA': 'shubra-kheima',
};

export const AREA_BY_KEY = new Map(GC_AREAS.map((a) => [a.key, a]));

/** Nearest Greater Cairo study area to a point (for network zones the dictionary does not know). */
export function nearestArea(lat: number, lng: number): AreaDef {
  let best = GC_AREAS[0];
  let bestD = Infinity;
  for (const a of GC_AREAS) {
    const d = (a.lat - lat) ** 2 + ((a.lng - lng) * Math.cos((lat * Math.PI) / 180)) ** 2;
    if (d < bestD) {
      bestD = d;
      best = a;
    }
  }
  return best;
}
