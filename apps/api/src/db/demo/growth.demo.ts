/* eslint-disable no-console */
import type { INestApplicationContext } from '@nestjs/common';
import { and, eq, inArray } from 'drizzle-orm';
import { ROLE_PERMISSIONS, type UserRole } from '@goturtle/shared';
import type { Db } from '../client';
import { brandApplications, brands, couriers, heroApplications, trainingModules, trainingQuestions, users, zones } from '../schema';
import { DB } from '../../core/database.module';
import { cairoDateTime } from '../helpers';
import type { Principal } from '../../common/principal';
import { OtpService } from '../../core/otp.service';
import { ApplicationKitService } from '../../modules/growth/application-kit.service';
import { BrandApplicationsService } from '../../modules/growth/brand-applications.service';
import { HeroApplicationsService } from '../../modules/growth/hero-applications.service';
import { TrainingService, type Learner } from '../../modules/growth/training.service';
import { ReferralsService } from '../../modules/growth/referrals.service';
import { CalculatorService } from '../../modules/growth/calculator.service';
import { BRAND_DOC_TYPES, requiredDocs, type ApplicationDocType, type ApplicationOwnerType } from '../../modules/growth/growth.constants';
import { documentScan } from './growth/document-png';

const META = { ip: '127.0.0.1', userAgent: 'growth-demo' };
/** Applicants choose their own password; the demo ones use the seed password so the approved brand can sign in. */
const PASSWORD = 'Turtle@2026';

function principal(u: typeof users.$inferSelect): Principal {
  return {
    kind: 'user', userId: u.id, name: u.name, role: u.role, actorType: 'STAFF', brandId: null, courierId: null, hubId: null,
    permissions: ROLE_PERMISSIONS[u.role as UserRole],
  };
}

/** Lessons and quiz questions every hero applicant takes. */
const MODULES = [
  {
    titleEn: 'Welcome to GoTurtle', titleAr: 'أهلًا بيك في GoTurtle',
    bodyEn: 'GoTurtle delivers parcels for online brands across Greater Cairo. Every parcel you carry is somebody\'s order: be on time, be polite and keep the parcel safe.\n\nYour day starts at your hub: you scan your parcels onto your run sheet, follow the route in the hero app and mark every stop as delivered or failed with a reason.',
    bodyAr: 'GoTurtle بتوصّل شحنات البراندات الأونلاين في القاهرة الكبرى. كل شحنة معاك هي أوردر حد مستنيه: خليك في ميعادك، اتكلم بأدب وحافظ على الشحنة.\n\nيومك بيبدأ من الفرع: بتعمل سكان للشحنات على الرن شيت، تمشي على الخط في أبلكيشن المندوبين، وتسجّل كل محطة اتسلمت أو لأ مع السبب.',
  },
  {
    titleEn: 'At the customer\'s door', titleAr: 'عند باب العميل',
    bodyEn: 'Call the customer when you are 10 minutes away. At the door, ask for the delivery code if the app asks for one and never hand over a parcel without it.\n\nIf the customer refuses or is not there, record the real reason and take a photo of the door or the parcel. Never mark a parcel as delivered before it is in the customer\'s hands.',
    bodyAr: 'كلّم العميل لما تبقى على بعد ١٠ دقايق. عند الباب، اطلب كود التسليم لو الأبلكيشن طالبه، وماتسلّمش الشحنة من غيره أبدًا.\n\nلو العميل رفض أو مش موجود، سجّل السبب الحقيقي وصوّر الباب أو الشحنة. وعمرك ما تسجّل الشحنة اتسلمت قبل ما تبقى في إيد العميل.',
    videoUrl: 'https://www.youtube.com/watch?v=goturtle-door',
  },
  {
    titleEn: 'Cash on delivery', titleAr: 'التحصيل عند الاستلام',
    bodyEn: 'Collect exactly the amount shown in the app. Count the money in front of the customer and keep it separate from your own.\n\nHand your cash over at the hub at the end of the day. Your cash limit is shown in the wallet tab; when you reach it, hand over before taking more stops.',
    bodyAr: 'حصّل المبلغ اللي ظاهر في الأبلكيشن بالظبط. عدّ الفلوس قدام العميل وخليها منفصلة عن فلوسك.\n\nسلّم الكاش في الفرع آخر اليوم. حد الكاش بتاعك ظاهر في المحفظة، ولما توصله سلّم قبل ما تاخد محطات تانية.',
  },
  {
    titleEn: 'Safety on the road', titleAr: 'الأمان في الطريق',
    bodyEn: 'Wear your helmet, follow the traffic rules and never use the phone while driving. If you have an accident or a parcel is damaged, stop safely and report it from the app at once.',
    bodyAr: 'البس الخوذة، امشي بقواعد المرور، وماتمسكش الموبايل وانت سايق. لو حصلت حادثة أو شحنة اتبهدلت، اقف في مكان أمان وبلّغ من الأبلكيشن فورًا.',
  },
];

const QUESTIONS: Array<{ m: number; en: string; ar: string; options: Array<[string, string]>; correct: number }> = [
  { m: 1, en: 'The app asks for a delivery code. The customer cannot find it. What do you do?', ar: 'الأبلكيشن طالب كود تسليم والعميل مش لاقيه. تعمل إيه؟', options: [['Hand over the parcel anyway', 'تسلّم الشحنة وخلاص'], ['Ask them to resend the code from the tracking link and wait', 'تطلب منه يبعت الكود تاني من لينك التتبع وتستنى'], ['Leave the parcel with the doorman', 'تسيب الشحنة مع البواب']], correct: 1 },
  { m: 1, en: 'When should you call the customer?', ar: 'تكلّم العميل إمتى؟', options: [['About 10 minutes before you arrive', 'قبل ما توصل بحوالي ١٠ دقايق'], ['Only if they do not open', 'بس لو مافتحش'], ['Never, the app does it', 'أبدًا، الأبلكيشن بيعمل كده']], correct: 0 },
  { m: 1, en: 'The customer is not home. What do you record?', ar: 'العميل مش في البيت. تسجّل إيه؟', options: [['Delivered', 'اتسلمت'], ['The real reason, with a photo', 'السبب الحقيقي مع صورة'], ['Nothing, try tomorrow', 'ولا حاجة، أجرّب بكره']], correct: 1 },
  { m: 2, en: 'How much cash do you collect?', ar: 'تحصّل كام؟', options: [['Exactly the amount in the app', 'المبلغ اللي في الأبلكيشن بالظبط'], ['The amount plus a tip', 'المبلغ وزيادة بقشيش'], ['Whatever the customer offers', 'اللي العميل يديهولك']], correct: 0 },
  { m: 2, en: 'You reached your cash limit. What next?', ar: 'وصلت لحد الكاش. تعمل إيه؟', options: [['Keep delivering', 'تكمّل توصيل'], ['Hand the cash over before more stops', 'تسلّم الكاش قبل محطات تانية'], ['Transfer it to your own wallet', 'تحوّله لمحفظتك']], correct: 1 },
  { m: 3, en: 'Can you use your phone while driving?', ar: 'ينفع تمسك الموبايل وانت سايق؟', options: [['Yes, to check the route', 'أيوه عشان أشوف الخط'], ['No, stop safely first', 'لأ، أقف في مكان أمان الأول'], ['Only on the highway', 'بس على الطريق السريع']], correct: 1 },
  { m: 3, en: 'A parcel got damaged on the way. What do you do?', ar: 'شحنة اتبهدلت في السكة. تعمل إيه؟', options: [['Deliver it and say nothing', 'أسلّمها وماقولش حاجة'], ['Report it from the app at once', 'أبلّغ من الأبلكيشن فورًا'], ['Throw it away', 'أرميها']], correct: 1 },
  { m: 0, en: 'Where does your working day start?', ar: 'يوم شغلك بيبدأ منين؟', options: [['At your hub, scanning your run sheet', 'من الفرع وانت بتعمل سكان للرن شيت'], ['At the first customer', 'من أول عميل'], ['At the brand\'s shop', 'من محل البراند']], correct: 0 },
];

const tomorrow = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Cairo', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(Date.now() + 24 * 3_600_000));

/**
 * v1.2 growth demo: hero training lessons and quiz, brand applications in every
 * status (one approved into a live brand), hero applications across the
 * recruitment board (one activated into a hero), quiz attempts, and referral
 * codes for a brand and a hero with invites that came through them. Everything
 * goes through the real services (documents are uploaded, codes verified, the
 * audit and timelines written). Idempotent: skipped once the demo applications exist.
 */
export async function seedGrowthDemo(app: INestApplicationContext): Promise<void> {
  const db = app.get<Db>(DB);
  const otp = app.get(OtpService);
  const kit = app.get(ApplicationKitService);
  const brandApps = app.get(BrandApplicationsService);
  const heroApps = app.get(HeroApplicationsService);
  const training = app.get(TrainingService);
  const referrals = app.get(ReferralsService);
  const calculator = app.get(CalculatorService);

  const [admin] = await db.select().from(users).where(eq(users.phone, '+201000000000')).limit(1);
  const [ops] = await db.select().from(users).where(eq(users.phone, '+201000000001')).limit(1);
  if (!ops) {
    console.log('• growth demo: base users missing — skipping');
    return;
  }
  const opsP = principal(ops);
  const adminP = admin ? principal(admin) : opsP;

  // ---------------------------------------------------------------- training content
  const [hasModule] = await db.select({ id: trainingModules.id }).from(trainingModules).limit(1);
  if (!hasModule) {
    const ids: string[] = [];
    for (const [i, m] of MODULES.entries()) {
      const row = await training.createModule({ ...m, sortOrder: (i + 1) * 10, isActive: true }, adminP, META);
      ids.push(row.id);
    }
    for (const [i, q] of QUESTIONS.entries()) {
      await training.createQuestion(
        { moduleId: ids[q.m], textEn: q.en, textAr: q.ar, options: q.options.map(([en, ar]) => ({ en, ar })), correctIndex: q.correct, sortOrder: (i + 1) * 10, isActive: true },
        adminP,
        META,
      );
    }
    console.log(`✔ growth: ${MODULES.length} training lessons and ${QUESTIONS.length} quiz questions`);
  }

  const DEMO_PHONES = ['+201155500001', '+201155500002', '+201155500003', '+201155500004', '+201155500005'];
  const [done] = await db.select({ id: brandApplications.id }).from(brandApplications).where(inArray(brandApplications.phone, DEMO_PHONES)).limit(1);
  if (done) {
    console.log('• growth demo already seeded — skipping');
    return;
  }

  const zoneRows = await db.select({ id: zones.id, code: zones.code }).from(zones);
  const zone = (code: string) => {
    const z = zoneRows.find((r) => r.code === code);
    if (!z) throw new Error(`growth demo: zone ${code} missing`);
    return z.id;
  };
  const [cgad] = await db.select().from(brands).where(eq(brands.code, 'CGAD')).limit(1);
  const heroRows = await db.select({ id: couriers.id, code: couriers.code }).from(couriers).where(inArray(couriers.code, ['HR-00001', 'HR-00002']));
  const hero1 = heroRows.find((h) => h.code === 'HR-00001');
  const hero2 = heroRows.find((h) => h.code === 'HR-00002');
  const brandCode = cgad ? await referrals.codeFor('BRAND', cgad.id) : undefined;
  const heroCode = hero1 ? await referrals.codeFor('COURIER', hero1.id) : undefined;

  let scan = 0;
  const uploadDocs = async (owner: ApplicationOwnerType, types: ApplicationDocType[]) => {
    const out: Array<{ type: ApplicationDocType; url: string }> = [];
    for (const type of types) {
      const saved = await kit.upload(owner, { buffer: documentScan(type, scan++), mimetype: 'image/png' });
      out.push({ type, url: saved.url });
    }
    return out;
  };
  const code = async (phone: string) => (await otp.issue(phone, 'LOGIN', { send: false })).code;

  // ---------------------------------------------------------------- brand applications
  type BrandSeed = {
    phone: string; businessName: string; ownerName: string; email: string; businessType: 'FASHION' | 'BEAUTY' | 'HOME' | 'FOOD' | 'ELECTRONICS';
    monthlyOrders: 'LT_50' | '50_200' | '200_1000' | 'GT_1000'; zone: string; address: string; taxNumber: string; crn: string; locale: 'ar' | 'en'; referral?: string;
    estimate?: boolean;
  };
  const brandSeeds: BrandSeed[] = [
    { phone: DEMO_PHONES[0], businessName: 'Lotus Home', ownerName: 'Sara Adel', email: 'sara@lotushome.eg', businessType: 'HOME', monthlyOrders: '200_1000', zone: 'CAI-ZAMALEK', address: '18 Abu El Feda St, Zamalek, 3rd floor', taxNumber: '512-334-781', crn: '88213', locale: 'en', referral: brandCode, estimate: true },
    { phone: DEMO_PHONES[1], businessName: 'كحك ستي', ownerName: 'منى إبراهيم', email: 'mona@kahkseti.eg', businessType: 'FOOD', monthlyOrders: '50_200', zone: 'CAI-HELIO', address: '7 شارع الأهرام، مصر الجديدة، بجوار البنك الأهلي', taxNumber: '498-120-336', crn: '45120', locale: 'ar' },
    { phone: DEMO_PHONES[2], businessName: 'Urban Sole', ownerName: 'Ahmed Fawzy', email: 'ahmed@urbansole.eg', businessType: 'FASHION', monthlyOrders: 'GT_1000', zone: 'CAI-NASR', address: '22 Abbas El Akkad, Nasr City, shop 4', taxNumber: '601-772-095', crn: '99031', locale: 'en' },
    { phone: DEMO_PHONES[3], businessName: 'Glow Lab', ownerName: 'Nada Samir', email: 'nada@glowlab.eg', businessType: 'BEAUTY', monthlyOrders: '50_200', zone: 'CAI-MAADI', address: 'Road 233, Degla, Maadi, villa 12', taxNumber: '377-410-218', crn: '61877', locale: 'ar', referral: brandCode },
    { phone: DEMO_PHONES[4], businessName: 'Quick Mobiles', ownerName: 'Tamer Lotfy', email: 'tamer@quickmobiles.eg', businessType: 'ELECTRONICS', monthlyOrders: 'LT_50', zone: 'CAI-DOWNTOWN', address: '3 Talaat Harb, Downtown, 1st floor', taxNumber: '233-901-664', crn: '30518', locale: 'en' },
  ];
  // The estimate the first applicant got from the public price calculator.
  const estimateInput = { pickupZoneId: zone('CAI-ZAMALEK'), deliveryZoneId: zone('CAI-NASR'), weightGrams: 1500, codAmountCents: 85_000, serviceLevel: 'STANDARD' as const };
  const estimate = await calculator.quote(estimateInput).then((q) => ({ ...estimateInput, totalFeesCents: q.quote.totalFeesCents })).catch(() => undefined);
  const brandIds: string[] = [];
  for (const b of brandSeeds) {
    const docs = await uploadDocs('BRAND', BRAND_DOC_TYPES);
    const res = await brandApps.submit(
      {
        businessName: b.businessName, ownerName: b.ownerName, phone: b.phone, otp: await code(b.phone), email: b.email, password: PASSWORD,
        businessType: b.businessType, monthlyOrders: b.monthlyOrders, pickupAddress: b.address, pickupZoneId: zone(b.zone),
        commercialRegNo: b.crn, taxNumber: b.taxNumber, documents: docs, referralCode: b.referral, locale: b.locale,
        estimate: b.estimate ? estimate : undefined,
      },
      META,
    );
    brandIds.push(res.application.id);
  }
  const brandDocs = async (id: string) => (await brandApps.detail(id)).documents.filter((d) => !d.supersededAt);
  // 0 Lotus Home: fresh, waiting. 1 كحك ستي: two papers accepted.
  for (const d of (await brandDocs(brandIds[1])).slice(0, 2)) await brandApps.reviewDocument(brandIds[1], d.id, { status: 'ACCEPTED' }, opsP, META);
  // 2 Urban Sole: tax card sent back, changes requested.
  for (const d of await brandDocs(brandIds[2])) {
    await brandApps.reviewDocument(brandIds[2], d.id, d.type === 'TAX_CARD' ? { status: 'REJECTED', note: 'The tax card photo is cut off. Please upload the whole card.' } : { status: 'ACCEPTED' }, opsP, META);
  }
  await brandApps.requestChanges(brandIds[2], 'Please upload a clear photo of the full tax card (both sides on one page are fine).', opsP, META);
  // 3 Glow Lab: approved into a live brand (its invite from Cairo Gadgets is now "joined").
  for (const d of await brandDocs(brandIds[3])) await brandApps.reviewDocument(brandIds[3], d.id, { status: 'ACCEPTED' }, opsP, META);
  await brandApps.addNote(brandIds[3], 'Called the owner: ships about 120 orders a month from Maadi, mostly COD.', opsP, META);
  await brandApps.approve(brandIds[3], { code: 'GLOW' }, opsP, META);
  // 4 Quick Mobiles: rejected.
  await brandApps.reject(brandIds[4], 'We cannot ship mobile phones with cash collection above our insurance limit yet.', opsP, META);
  console.log('✔ growth: 5 brand applications (submitted, in review, changes requested, approved → GLOW, rejected)');

  // ---------------------------------------------------------------- hero applications
  const nationalId = (i: number) => `2${String(90 + (i % 9)).padStart(2, '0')}${String((i % 12) + 1).padStart(2, '0')}${String((i % 27) + 1).padStart(2, '0')}01${String(4100 + i).padStart(4, '0')}${(i * 3) % 10}`;
  type HeroSeed = { phone: string; name: string; zone: string; vehicle: 'MOTORCYCLE' | 'SCOOTER' | 'BICYCLE' | 'CAR'; locale: 'ar' | 'en'; referral?: string };
  const heroSeeds: HeroSeed[] = [
    { phone: '+201066600001', name: 'محمود سيد', zone: 'CAI-SHUBRA', vehicle: 'MOTORCYCLE', locale: 'ar', referral: heroCode },
    { phone: '+201066600002', name: 'Youssef Nabil', zone: 'CAI-NASR', vehicle: 'SCOOTER', locale: 'en' },
    { phone: '+201066600003', name: 'عمر حمدي', zone: 'CAI-MAADI', vehicle: 'MOTORCYCLE', locale: 'ar' },
    { phone: '+201066600004', name: 'Karim Hosny', zone: 'CAI-HELIO', vehicle: 'BICYCLE', locale: 'en', referral: heroCode },
    { phone: '+201066600005', name: 'إسلام فتحي', zone: 'CAI-ZAMALEK', vehicle: 'MOTORCYCLE', locale: 'ar' },
    { phone: '+201066600006', name: 'Mostafa Ragab', zone: 'CAI-NASR', vehicle: 'MOTORCYCLE', locale: 'ar', referral: heroCode },
    { phone: '+201066600007', name: 'حسن عادل', zone: 'CAI-MOKATTAM', vehicle: 'CAR', locale: 'ar' },
  ];
  const heroIds: string[] = [];
  for (const [i, h] of heroSeeds.entries()) {
    const docs = await uploadDocs('HERO', requiredDocs('HERO', h.vehicle));
    const res = await heroApps.submit(
      { name: h.name, phone: h.phone, otp: await code(h.phone), zoneId: zone(h.zone), vehicleType: h.vehicle, nationalId: nationalId(i + 1), documents: docs, referralCode: h.referral, locale: h.locale },
      META,
    );
    heroIds.push(res.application.id);
  }
  const heroDocs = async (id: string) => (await heroApps.detail(id)).documents.filter((d) => !d.supersededAt);
  const acceptAll = async (id: string) => {
    for (const d of await heroDocs(id)) if (d.status !== 'ACCEPTED') await heroApps.reviewDocument(id, d.id, { status: 'ACCEPTED' }, opsP, META);
  };
  const takeQuiz = async (l: Learner, pass: boolean) => {
    const overview = await training.overview(l);
    for (const m of overview.modules) if (!m.completed) await training.completeModule(l, m.id);
    const attempt = await training.startAttempt(l);
    const qs = await db.select({ id: trainingQuestions.id, correctIndex: trainingQuestions.correctIndex, options: trainingQuestions.options }).from(trainingQuestions).where(inArray(trainingQuestions.id, attempt.questions.map((q) => q.id)));
    const answers = attempt.questions.map((q, i) => {
      const row = qs.find((r) => r.id === q.id)!;
      return pass || i % 2 ? row.correctIndex : (row.correctIndex + 1) % row.options.length;
    });
    await training.submitAttempt(l, attempt.attemptId, { answers });
  };
  // 0 محمود: just applied (invited by HR-00001). 1 Youssef: one paper sent back.
  const y = await heroDocs(heroIds[1]);
  await heroApps.reviewDocument(heroIds[1], y[0].id, { status: 'ACCEPTED' }, opsP, META);
  const photo = y.find((d) => d.type === 'PERSONAL_PHOTO');
  if (photo) await heroApps.reviewDocument(heroIds[1], photo.id, { status: 'REJECTED', note: 'The photo is dark. Please take it facing a window.' }, opsP, META);
  // 2 عمر: papers checked.
  await acceptAll(heroIds[2]);
  await heroApps.moveStage(heroIds[2], { stage: 'DOCS_CHECKED' }, opsP, META);
  // 3 Karim: interview tomorrow, one failed quiz attempt already.
  await acceptAll(heroIds[3]);
  await heroApps.moveStage(heroIds[3], { stage: 'INTERVIEW', interviewAt: cairoDateTime(tomorrow(), '11:30').toISOString(), note: 'Nasr City hub, ask for Mona. Bring your original ID.' }, opsP, META);
  await takeQuiz({ heroApplicationId: heroIds[3] }, false);
  // 4 إسلام: in training and passed the quiz, ready to activate.
  await acceptAll(heroIds[4]);
  await heroApps.moveStage(heroIds[4], { stage: 'TRAINING' }, opsP, META);
  await takeQuiz({ heroApplicationId: heroIds[4] }, true);
  // 5 Mostafa: activated into a hero (his invite from HR-00001 is now "joined").
  await acceptAll(heroIds[5]);
  await heroApps.moveStage(heroIds[5], { stage: 'INTERVIEW', interviewAt: cairoDateTime(tomorrow(), '10:00').toISOString() }, opsP, META);
  await heroApps.moveStage(heroIds[5], { stage: 'TRAINING' }, opsP, META);
  await takeQuiz({ heroApplicationId: heroIds[5] }, true);
  await heroApps.activate(heroIds[5], { employmentType: 'FREELANCE' }, opsP, META);
  // 6 حسن: rejected.
  await heroApps.reject(heroIds[6], 'We are not hiring car drivers in Mokattam at the moment. We will contact you when we do.', opsP, META);
  // A working hero refreshes the training too.
  if (hero2) await takeQuiz({ courierId: hero2.id }, true);
  console.log('✔ growth: 7 hero applications across the board (one activated, one rejected) and quiz attempts');

  const evaluated = await referrals.evaluate();
  const joined = await db.select({ id: heroApplications.id }).from(heroApplications).where(and(inArray(heroApplications.id, heroIds), eq(heroApplications.stage, 'ACTIVATED')));
  console.log(`✔ growth: referral codes ${[brandCode, heroCode].filter(Boolean).join(', ')} (${joined.length} hero joined, ${evaluated.checked} referrals checked)`);
}
