import { HttpStatus, Injectable } from '@nestjs/common';
import { ServiceLevel, type QuoteInput } from '@goturtle/shared';
import { DomainError, notFound } from '../../common/errors';
import { NetworkService } from '../network/network.service';
import { PricingService } from '../pricing/pricing.service';
import { SettingsService } from '../settings/settings.service';
import type { CalculatorQuoteDto } from './growth.dto';

const LEVEL_ORDER = Object.values(ServiceLevel) as ServiceLevel[];

/**
 * Public price calculator. It quotes with the real pricing engine from the
 * plan chosen in Settings → Growth (the default plan when none is chosen), so
 * what a visitor sees is what a new brand on that plan pays.
 */
@Injectable()
export class CalculatorService {
  constructor(
    private readonly settings: SettingsService,
    private readonly pricing: PricingService,
    private readonly network: NetworkService,
  ) {}

  /** The configured public plan; falls back to the default plan when the chosen one was deleted. */
  private async rateCard() {
    const { calculatorEnabled, calculatorPlanId } = await this.settings.get('growth');
    if (!calculatorEnabled) throw new DomainError('CALCULATOR_DISABLED', 'The price calculator is not available right now', HttpStatus.FORBIDDEN);
    if (calculatorPlanId) {
      try {
        return await this.pricing.rateCardForPlan(calculatorPlanId);
      } catch {
        // fall through to the default plan
      }
    }
    return this.pricing.rateCardForPlan(await this.pricing.defaultPlanId());
  }

  /** Zones and service types the form offers. */
  async options() {
    const { calculatorEnabled } = await this.settings.get('growth');
    if (!calculatorEnabled) return { enabled: false as const, zones: [], serviceLevels: [], includedWeightGrams: 0 };
    const rate = await this.rateCard();
    const zones = await this.network.serviceableZones();
    const tiers = new Set(zones.map((z) => z.tier));
    // A service type is offered when the plan prices it for at least one served tier.
    const levels = LEVEL_ORDER.filter((l) => rate.card.rules.some((r) => r.serviceLevel === l && tiers.has(r.tier)));
    return { enabled: true as const, zones, serviceLevels: levels, includedWeightGrams: rate.card.includedWeightGrams };
  }

  async quote(dto: CalculatorQuoteDto) {
    const rate = await this.rateCard();
    const delivery = await this.network.zoneById(dto.deliveryZoneId);
    if (!delivery) throw notFound('Zone', dto.deliveryZoneId);
    if (!delivery.isActive) throw new DomainError('ZONE_INACTIVE', `Zone ${delivery.code} is not serviceable at the moment`, HttpStatus.UNPROCESSABLE_ENTITY);
    let pickup = null;
    if (dto.pickupZoneId) {
      pickup = await this.network.zoneById(dto.pickupZoneId);
      if (!pickup) throw notFound('Zone', dto.pickupZoneId);
      if (!pickup.isActive) throw new DomainError('ZONE_INACTIVE', `We do not pick up from ${pickup.code} at the moment`, HttpStatus.UNPROCESSABLE_ENTITY);
    }
    const input: QuoteInput = {
      tier: delivery.tier,
      serviceLevel: dto.serviceLevel ?? 'STANDARD',
      type: 'DELIVERY',
      weightGrams: dto.weightGrams,
      paymentMethod: dto.codAmountCents > 0 ? 'COD' : 'PREPAID',
      codAmountCents: dto.codAmountCents,
      declaredValueCents: 0,
      feesPaidBy: 'BRAND',
    };
    const quote = this.pricing.computeQuote(rate.card, input);
    const brief = (z: NonNullable<typeof pickup>) => ({ id: z.id, code: z.code, nameEn: z.nameEn, nameAr: z.nameAr });
    return {
      pickupZone: pickup ? brief(pickup) : null,
      deliveryZone: { ...brief(delivery), slaHours: delivery.slaHours },
      input: { weightGrams: input.weightGrams, codAmountCents: input.codAmountCents, serviceLevel: input.serviceLevel },
      includedWeightGrams: rate.card.includedWeightGrams,
      vatBp: rate.card.vatBp,
      quote,
    };
  }
}
