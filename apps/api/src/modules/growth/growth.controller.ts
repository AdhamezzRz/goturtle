import {
  BadRequestException, Body, Controller, Delete, Get, Headers, HttpCode, Param, Patch, Post, Query, UploadedFile, UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiBody, ApiConsumes, ApiHeader, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { memoryStorage } from 'multer';
import { VehicleType } from '@goturtle/shared';
import { Access, CurrentPrincipal, Public, RequestMeta, type RequestMetaInfo } from '../../common/decorators';
import { requireCourierId, type Principal } from '../../common/principal';
import { OtpService } from '../../core/otp.service';
import { config } from '../../config';
import { requireBrandId } from '../users/access';
import { SettingsService } from '../settings/settings.service';
import { ApplicationKitService } from './application-kit.service';
import { BrandApplicationsService } from './brand-applications.service';
import { CalculatorService } from './calculator.service';
import { HeroApplicationsService } from './hero-applications.service';
import { ReferralsService } from './referrals.service';
import { TrainingService } from './training.service';
import { APPLICANT_TOKEN_HEADER, BRAND_DOC_TYPES, BUSINESS_TYPES, DOCUMENT_MIME, HERO_DOC_TYPES, NO_LICENCE_VEHICLES, VOLUME_BUCKETS } from './growth.constants';
import {
  ActivateHeroDto, ApplicantLoginDto, ApproveBrandApplicationDto, CalculatorQuoteDto, CreateBrandApplicationDto, CreateHeroApplicationDto,
  DocumentInputDto, HeroApplicantLoginDto, ListAttemptsQuery, ListBrandApplicationsQuery, ListHeroApplicationsQuery, ListReferralsQuery,
  MoveHeroStageDto, NoteDto, ReasonDto, RequestOtpDto, ReviewDocumentDto, SubmitAttemptDto, TrainingModuleDto, TrainingQuestionDto,
  UpdateBrandApplicationDto, UpdateTrainingModuleDto, UpdateTrainingQuestionDto,
} from './growth.dto';

/*
 * Public limits are per client IP (many Egyptian mobile users share one CGNAT
 * address, so they are generous for people and tight for scripts).
 */
const VIEW_LIMIT = { default: { limit: 120, ttl: 60_000 } };
const QUOTE_LIMIT = { default: { limit: 30, ttl: 60_000 } };
const OTP_LIMIT = { default: { limit: 10, ttl: 60_000 } };
const UPLOAD_LIMIT = { default: { limit: 40, ttl: 60_000 } };
const SUBMIT_LIMIT = { default: { limit: 10, ttl: 60_000 } };
const LOGIN_LIMIT = { default: { limit: 10, ttl: 60_000 } };

const TOKEN_HEADER = ApiHeader({ name: 'X-Applicant-Token', description: 'Applicant session returned when the application was submitted or by …/login' });

// ------------------------------------------------------------------ public: config, calculator, OTP, uploads

@ApiTags('Growth — public')
@Controller({ path: 'growth/public', version: '1' })
export class GrowthPublicController {
  constructor(
    private readonly settings: SettingsService,
    private readonly calculator: CalculatorService,
    private readonly referrals: ReferralsService,
    private readonly otp: OtpService,
    private readonly kit: ApplicationKitService,
    private readonly brandApps: BrandApplicationsService,
    private readonly heroApps: HeroApplicationsService,
  ) {}

  @Public()
  @Throttle(VIEW_LIMIT)
  @Get('config')
  @ApiOperation({ summary: 'What the public signup / join / pricing pages need: which flows are open, document lists, upload limits' })
  async configuration() {
    const g = await this.settings.get('growth');
    return {
      signupEnabled: g.signupEnabled, recruitmentEnabled: g.recruitmentEnabled, calculatorEnabled: g.calculatorEnabled, referralsEnabled: g.referralsEnabled,
      trainingRequired: g.trainingRequired, maxDocumentMb: g.maxDocumentMb, documentMime: DOCUMENT_MIME,
      businessTypes: BUSINESS_TYPES, volumeBuckets: VOLUME_BUCKETS, vehicleTypes: Object.values(VehicleType),
      brandDocuments: BRAND_DOC_TYPES, heroDocuments: HERO_DOC_TYPES, noLicenceVehicles: NO_LICENCE_VEHICLES,
    };
  }

  @Public()
  @Throttle(VIEW_LIMIT)
  @Get('calculator/options')
  @ApiOperation({ summary: 'Zones and service types offered by the public price calculator' })
  calculatorOptions() {
    return this.calculator.options();
  }

  @Public()
  @Throttle(QUOTE_LIMIT)
  @Post('calculator/quote')
  @HttpCode(200)
  @ApiOperation({ summary: 'Real quote from the public pricing plan (rate limited: 30 per minute per IP)' })
  calculatorQuote(@Body() dto: CalculatorQuoteDto) {
    return this.calculator.quote(dto);
  }

  @Public()
  @Throttle(VIEW_LIMIT)
  @Get('referral/:code')
  @ApiOperation({ summary: 'Is this invite code valid, and who invited (shown on the signup forms)' })
  referral(@Param('code') code: string) {
    return this.referrals.publicLookup(code);
  }

  @Public()
  @Throttle(OTP_LIMIT)
  @Post('otp')
  @HttpCode(200)
  @ApiOperation({ summary: 'SMS code to verify the applicant’s phone (brand-signup, hero-signup) or to sign a hero applicant in (hero-login)' })
  async requestOtp(@Body() dto: RequestOtpDto) {
    const phone =
      dto.flow === 'brand-signup' ? await this.brandApps.assertCanApply(dto.phone)
      : dto.flow === 'hero-signup' ? await this.heroApps.assertCanApply(dto.phone)
      : await this.heroApps.assertHasApplication(dto.phone);
    const out = await this.otp.issue(phone, 'LOGIN', { locale: dto.locale });
    return { expiresInMinutes: out.expiresInMinutes, devCode: out.devCode };
  }

  @Public()
  @Throttle(UPLOAD_LIMIT)
  @Post('uploads')
  @ApiConsumes('multipart/form-data')
  @ApiBody({ schema: { type: 'object', properties: { file: { type: 'string', format: 'binary' } } } })
  @UseInterceptors(FileInterceptor('file', { storage: memoryStorage(), limits: { fileSize: config.maxUploadMb * 1024 * 1024 } }))
  @ApiOperation({ summary: 'Upload one KYC / onboarding document (JPG, PNG, WebP or PDF up to the configured size); returns the URL to submit' })
  upload(@UploadedFile() file: Express.Multer.File | undefined, @Query('flow') flow: string) {
    if (flow !== 'brand' && flow !== 'hero') throw new BadRequestException('flow must be brand or hero');
    return this.kit.upload(flow === 'brand' ? 'BRAND' : 'HERO', file);
  }
}

// ------------------------------------------------------------------ public: brand applicant

@ApiTags('Growth — brand signup')
@Controller({ path: 'growth/public/brand-applications', version: '1' })
export class BrandApplicantController {
  constructor(
    private readonly apps: BrandApplicationsService,
    private readonly kit: ApplicationKitService,
  ) {}

  @Public()
  @Throttle(SUBMIT_LIMIT)
  @Post()
  @ApiOperation({ summary: 'Submit a brand application (phone verified by OTP, KYC documents attached) → pending application + applicant session' })
  submit(@Body() dto: CreateBrandApplicationDto, @RequestMeta() meta: RequestMetaInfo) {
    return this.apps.submit(dto, meta);
  }

  @Public()
  @Throttle(LOGIN_LIMIT)
  @Post('login')
  @HttpCode(200)
  @ApiOperation({ summary: 'Applicant signs in with phone + the password chosen at signup' })
  login(@Body() dto: ApplicantLoginDto) {
    return this.apps.login(dto);
  }

  @Public()
  @Throttle(VIEW_LIMIT)
  @Get('me')
  @TOKEN_HEADER
  @ApiOperation({ summary: 'Application status: decision, what is missing, each document and its review' })
  async me(@Headers(APPLICANT_TOKEN_HEADER) token: string) {
    return this.apps.mine(await this.kit.verifyToken('BRAND', token));
  }

  @Public()
  @Throttle(SUBMIT_LIMIT)
  @Patch('me')
  @TOKEN_HEADER
  @ApiOperation({ summary: 'Correct details while changes are requested' })
  async update(@Headers(APPLICANT_TOKEN_HEADER) token: string, @Body() dto: UpdateBrandApplicationDto, @RequestMeta() meta: RequestMetaInfo) {
    return this.apps.updateMine(await this.kit.verifyToken('BRAND', token), dto, meta);
  }

  @Public()
  @Throttle(UPLOAD_LIMIT)
  @Post('me/documents')
  @HttpCode(200)
  @TOKEN_HEADER
  @ApiOperation({ summary: 'Replace a missing or rejected document' })
  async addDocument(@Headers(APPLICANT_TOKEN_HEADER) token: string, @Body() dto: DocumentInputDto, @RequestMeta() meta: RequestMetaInfo) {
    return this.apps.addDocument(await this.kit.verifyToken('BRAND', token), dto, meta);
  }

  @Public()
  @Throttle(SUBMIT_LIMIT)
  @Post('me/resubmit')
  @HttpCode(200)
  @TOKEN_HEADER
  @ApiOperation({ summary: 'Send the application back for review after fixing what was asked' })
  async resubmit(@Headers(APPLICANT_TOKEN_HEADER) token: string, @RequestMeta() meta: RequestMetaInfo) {
    return this.apps.resubmit(await this.kit.verifyToken('BRAND', token), meta);
  }
}

// ------------------------------------------------------------------ public: hero applicant

@ApiTags('Growth — hero recruitment')
@Controller({ path: 'growth/public/hero-applications', version: '1' })
export class HeroApplicantController {
  constructor(
    private readonly apps: HeroApplicationsService,
    private readonly kit: ApplicationKitService,
    private readonly training: TrainingService,
  ) {}

  @Public()
  @Throttle(SUBMIT_LIMIT)
  @Post()
  @ApiOperation({ summary: 'Apply to deliver with GoTurtle (phone verified by OTP, documents attached)' })
  submit(@Body() dto: CreateHeroApplicationDto, @RequestMeta() meta: RequestMetaInfo) {
    return this.apps.submit(dto, meta);
  }

  @Public()
  @Throttle(LOGIN_LIMIT)
  @Post('login')
  @HttpCode(200)
  @ApiOperation({ summary: 'Applicant signs in with phone + SMS code (flow hero-login)' })
  login(@Body() dto: HeroApplicantLoginDto) {
    return this.apps.login(dto);
  }

  @Public()
  @Throttle(VIEW_LIMIT)
  @Get('me')
  @TOKEN_HEADER
  @ApiOperation({ summary: 'Where the application stands, documents and training result' })
  async me(@Headers(APPLICANT_TOKEN_HEADER) token: string) {
    return this.apps.mine(await this.kit.verifyToken('HERO', token));
  }

  @Public()
  @Throttle(UPLOAD_LIMIT)
  @Post('me/documents')
  @HttpCode(200)
  @TOKEN_HEADER
  async addDocument(@Headers(APPLICANT_TOKEN_HEADER) token: string, @Body() dto: DocumentInputDto, @RequestMeta() meta: RequestMetaInfo) {
    return this.apps.addDocument(await this.kit.verifyToken('HERO', token), dto, meta);
  }

  private async learner(token: string) {
    return this.apps.learner(await this.kit.verifyToken('HERO', token));
  }

  @Public()
  @Throttle(VIEW_LIMIT)
  @Get('me/training')
  @TOKEN_HEADER
  @ApiOperation({ summary: 'Training modules and quiz status for the applicant' })
  async trainingOverview(@Headers(APPLICANT_TOKEN_HEADER) token: string) {
    return this.training.overview(await this.learner(token));
  }

  @Public()
  @Throttle(VIEW_LIMIT)
  @Post('me/training/modules/:moduleId/complete')
  @HttpCode(200)
  @TOKEN_HEADER
  async completeModule(@Headers(APPLICANT_TOKEN_HEADER) token: string, @Param('moduleId') moduleId: string) {
    return this.training.completeModule(await this.learner(token), moduleId);
  }

  @Public()
  @Throttle(SUBMIT_LIMIT)
  @Post('me/training/attempts')
  @TOKEN_HEADER
  @ApiOperation({ summary: 'Start (or resume) a quiz attempt' })
  async startAttempt(@Headers(APPLICANT_TOKEN_HEADER) token: string) {
    return this.training.startAttempt(await this.learner(token));
  }

  @Public()
  @Throttle(SUBMIT_LIMIT)
  @Post('me/training/attempts/:attemptId/submit')
  @HttpCode(200)
  @TOKEN_HEADER
  async submitAttempt(@Headers(APPLICANT_TOKEN_HEADER) token: string, @Param('attemptId') attemptId: string, @Body() dto: SubmitAttemptDto) {
    return this.training.submitAttempt(await this.learner(token), attemptId, dto);
  }
}

// ------------------------------------------------------------------ Ops: brand applications

@ApiTags('Growth — brand applications (Ops)')
@ApiBearerAuth()
@Controller({ path: 'growth/brand-applications', version: '1' })
export class BrandApplicationsController {
  constructor(private readonly apps: BrandApplicationsService) {}

  @Access({ actors: ['staff'], permissions: ['brands.read'] })
  @Get()
  @ApiOperation({ summary: 'Approval queue with counts per status' })
  list(@Query() q: ListBrandApplicationsQuery) {
    return this.apps.list(q);
  }

  @Access({ actors: ['staff'], permissions: ['brands.read'] })
  @Get(':id')
  @ApiOperation({ summary: 'Application with documents (and their history), timeline and possible duplicates' })
  detail(@Param('id') id: string) {
    return this.apps.detail(id);
  }

  @Access({ actors: ['staff'], permissions: ['brands.manage'] })
  @Post(':id/documents/:documentId/review')
  @HttpCode(200)
  reviewDocument(@Param('id') id: string, @Param('documentId') documentId: string, @Body() dto: ReviewDocumentDto, @CurrentPrincipal() p: Principal, @RequestMeta() meta: RequestMetaInfo) {
    return this.apps.reviewDocument(id, documentId, dto, p, meta);
  }

  @Access({ actors: ['staff'], permissions: ['brands.manage'] })
  @Post(':id/approve')
  @HttpCode(200)
  @ApiOperation({ summary: 'Creates the brand, its owner (with the password chosen at signup) and pickup location, then welcomes the owner' })
  approve(@Param('id') id: string, @Body() dto: ApproveBrandApplicationDto, @CurrentPrincipal() p: Principal, @RequestMeta() meta: RequestMetaInfo) {
    return this.apps.approve(id, dto, p, meta);
  }

  @Access({ actors: ['staff'], permissions: ['brands.manage'] })
  @Post(':id/request-changes')
  @HttpCode(200)
  requestChanges(@Param('id') id: string, @Body() dto: ReasonDto, @CurrentPrincipal() p: Principal, @RequestMeta() meta: RequestMetaInfo) {
    return this.apps.requestChanges(id, dto.reason, p, meta);
  }

  @Access({ actors: ['staff'], permissions: ['brands.manage'] })
  @Post(':id/reject')
  @HttpCode(200)
  reject(@Param('id') id: string, @Body() dto: ReasonDto, @CurrentPrincipal() p: Principal, @RequestMeta() meta: RequestMetaInfo) {
    return this.apps.reject(id, dto.reason, p, meta);
  }

  @Access({ actors: ['staff'], permissions: ['brands.manage'] })
  @Post(':id/notes')
  @HttpCode(200)
  @ApiOperation({ summary: 'Internal note (never shown to the applicant)' })
  note(@Param('id') id: string, @Body() dto: NoteDto, @CurrentPrincipal() p: Principal, @RequestMeta() meta: RequestMetaInfo) {
    return this.apps.addNote(id, dto.body, p, meta);
  }
}

// ------------------------------------------------------------------ Ops: hero recruitment

@ApiTags('Growth — hero recruitment (Ops)')
@ApiBearerAuth()
@Controller({ path: 'growth/hero-applications', version: '1' })
export class HeroApplicationsController {
  constructor(private readonly apps: HeroApplicationsService) {}

  @Access({ actors: ['staff'], permissions: ['couriers.read'] })
  @Get('board')
  @ApiOperation({ summary: 'Pipeline board: applied → documents checked → interview → training, with totals for every stage' })
  board(@Query() q: ListHeroApplicationsQuery) {
    return this.apps.board(q);
  }

  @Access({ actors: ['staff'], permissions: ['couriers.read'] })
  @Get('hubs')
  @ApiOperation({ summary: 'Active hubs for the activation dialog' })
  hubs() {
    return this.apps.hubOptions();
  }

  @Access({ actors: ['staff'], permissions: ['couriers.read'] })
  @Get()
  @ApiOperation({ summary: 'All applications (filter by stage, including activated and rejected)' })
  list(@Query() q: ListHeroApplicationsQuery) {
    return this.apps.list(q);
  }

  @Access({ actors: ['staff'], permissions: ['couriers.read'] })
  @Get(':id')
  detail(@Param('id') id: string) {
    return this.apps.detail(id);
  }

  @Access({ actors: ['staff'], permissions: ['couriers.manage'] })
  @Post(':id/documents/:documentId/review')
  @HttpCode(200)
  reviewDocument(@Param('id') id: string, @Param('documentId') documentId: string, @Body() dto: ReviewDocumentDto, @CurrentPrincipal() p: Principal, @RequestMeta() meta: RequestMetaInfo) {
    return this.apps.reviewDocument(id, documentId, dto, p, meta);
  }

  @Access({ actors: ['staff'], permissions: ['couriers.manage'] })
  @Post(':id/stage')
  @HttpCode(200)
  @ApiOperation({ summary: 'Move the applicant to another open stage, with an optional note / interview time' })
  stage(@Param('id') id: string, @Body() dto: MoveHeroStageDto, @CurrentPrincipal() p: Principal, @RequestMeta() meta: RequestMetaInfo) {
    return this.apps.moveStage(id, dto, p, meta);
  }

  @Access({ actors: ['staff'], permissions: ['couriers.manage'] })
  @Post(':id/activate')
  @HttpCode(200)
  @ApiOperation({ summary: 'Create the hero through the couriers service (documents accepted and, when required, training passed)' })
  activate(@Param('id') id: string, @Body() dto: ActivateHeroDto, @CurrentPrincipal() p: Principal, @RequestMeta() meta: RequestMetaInfo) {
    return this.apps.activate(id, dto, p, meta);
  }

  @Access({ actors: ['staff'], permissions: ['couriers.manage'] })
  @Post(':id/reject')
  @HttpCode(200)
  reject(@Param('id') id: string, @Body() dto: ReasonDto, @CurrentPrincipal() p: Principal, @RequestMeta() meta: RequestMetaInfo) {
    return this.apps.reject(id, dto.reason, p, meta);
  }

  @Access({ actors: ['staff'], permissions: ['couriers.manage'] })
  @Post(':id/notes')
  @HttpCode(200)
  note(@Param('id') id: string, @Body() dto: NoteDto, @CurrentPrincipal() p: Principal, @RequestMeta() meta: RequestMetaInfo) {
    return this.apps.addNote(id, dto.body, p, meta);
  }
}

// ------------------------------------------------------------------ Ops: training content

@ApiTags('Growth — hero training (Ops)')
@ApiBearerAuth()
@Controller({ path: 'growth/training', version: '1' })
export class TrainingAdminController {
  constructor(private readonly training: TrainingService) {}

  @Access({ actors: ['staff'], permissions: ['couriers.read'] })
  @Get('modules')
  modules() {
    return this.training.listModules();
  }

  @Access({ actors: ['staff'], permissions: ['couriers.manage'] })
  @Post('modules')
  createModule(@Body() dto: TrainingModuleDto, @CurrentPrincipal() p: Principal, @RequestMeta() meta: RequestMetaInfo) {
    return this.training.createModule(dto, p, meta);
  }

  @Access({ actors: ['staff'], permissions: ['couriers.manage'] })
  @Patch('modules/:id')
  updateModule(@Param('id') id: string, @Body() dto: UpdateTrainingModuleDto, @CurrentPrincipal() p: Principal, @RequestMeta() meta: RequestMetaInfo) {
    return this.training.updateModule(id, dto, p, meta);
  }

  @Access({ actors: ['staff'], permissions: ['couriers.manage'] })
  @Delete('modules/:id')
  deleteModule(@Param('id') id: string, @CurrentPrincipal() p: Principal, @RequestMeta() meta: RequestMetaInfo) {
    return this.training.deleteModule(id, p, meta);
  }

  @Access({ actors: ['staff'], permissions: ['couriers.read'] })
  @Get('questions')
  questions() {
    return this.training.listQuestions();
  }

  @Access({ actors: ['staff'], permissions: ['couriers.manage'] })
  @Post('questions')
  createQuestion(@Body() dto: TrainingQuestionDto, @CurrentPrincipal() p: Principal, @RequestMeta() meta: RequestMetaInfo) {
    return this.training.createQuestion(dto, p, meta);
  }

  @Access({ actors: ['staff'], permissions: ['couriers.manage'] })
  @Patch('questions/:id')
  updateQuestion(@Param('id') id: string, @Body() dto: UpdateTrainingQuestionDto, @CurrentPrincipal() p: Principal, @RequestMeta() meta: RequestMetaInfo) {
    return this.training.updateQuestion(id, dto, p, meta);
  }

  @Access({ actors: ['staff'], permissions: ['couriers.manage'] })
  @Delete('questions/:id')
  deleteQuestion(@Param('id') id: string, @CurrentPrincipal() p: Principal, @RequestMeta() meta: RequestMetaInfo) {
    return this.training.deleteQuestion(id, p, meta);
  }

  @Access({ actors: ['staff'], permissions: ['couriers.read'] })
  @Get('attempts')
  @ApiOperation({ summary: 'Quiz attempts and scores of applicants and heroes' })
  attempts(@Query() q: ListAttemptsQuery) {
    return this.training.attempts(q);
  }
}

// ------------------------------------------------------------------ referrals (Ops report + brand portal)

@ApiTags('Growth — referrals')
@ApiBearerAuth()
@Controller({ path: 'growth/referrals', version: '1' })
export class ReferralsController {
  constructor(private readonly referrals: ReferralsService) {}

  @Access({ actors: ['brand'] })
  @Get('mine')
  @ApiOperation({ summary: 'Brand portal “Refer a brand”: my code, share links, rules and what I earned' })
  mine(@CurrentPrincipal() p: Principal) {
    return this.referrals.mine('BRAND', requireBrandId(p));
  }

  @Access({ actors: ['staff'], permissions: ['finance.read'] })
  @Get()
  @ApiOperation({ summary: 'Referrals and payouts report' })
  report(@Query() q: ListReferralsQuery) {
    return this.referrals.report(q);
  }

  @Access({ actors: ['staff'], permissions: ['finance.manage'] })
  @Post('recheck')
  @HttpCode(200)
  @ApiOperation({ summary: 'Run the qualification check now (it also runs every 10 minutes) and pay the bonuses that are due' })
  recheck() {
    return this.referrals.evaluate();
  }
}

// ------------------------------------------------------------------ hero app

@ApiTags('Hero — training & invites')
@ApiBearerAuth()
@Access({ actors: ['courier'] })
@Controller({ path: 'hero', version: '1' })
export class HeroGrowthController {
  constructor(
    private readonly training: TrainingService,
    private readonly referrals: ReferralsService,
  ) {}

  @Get('training')
  @ApiOperation({ summary: 'Training modules and my quiz status' })
  overview(@CurrentPrincipal() p: Principal) {
    return this.training.overview({ courierId: requireCourierId(p) });
  }

  @Post('training/modules/:moduleId/complete')
  @HttpCode(200)
  completeModule(@CurrentPrincipal() p: Principal, @Param('moduleId') moduleId: string) {
    return this.training.completeModule({ courierId: requireCourierId(p) }, moduleId);
  }

  @Post('training/attempts')
  startAttempt(@CurrentPrincipal() p: Principal) {
    return this.training.startAttempt({ courierId: requireCourierId(p) });
  }

  @Post('training/attempts/:attemptId/submit')
  @HttpCode(200)
  submitAttempt(@CurrentPrincipal() p: Principal, @Param('attemptId') attemptId: string, @Body() dto: SubmitAttemptDto) {
    return this.training.submitAttempt({ courierId: requireCourierId(p) }, attemptId, dto);
  }

  @Get('referrals')
  @ApiOperation({ summary: '“Invite a friend”: my code, share links, rules and what I earned' })
  myReferrals(@CurrentPrincipal() p: Principal) {
    return this.referrals.mine('COURIER', requireCourierId(p));
  }
}
