/* eslint-disable no-console */
import { NestFactory } from '@nestjs/core';
import type { INestApplicationContext } from '@nestjs/common';
import { AppModule } from '../../app.module';
import { seedOperationsDemo } from './operations.demo';
import { seedWorkforceDemo } from './workforce.demo';
import { seedPlatformDemo } from './platform.demo';
import { seedIntegrityDemo } from './integrity.demo';
import { seedMoneyDemo } from './money.demo';
import { seedIntakeDemo } from './intake.demo';
import { seedCustomerDemo } from './customer.demo'; // v1.2 customer
import { seedMarketDemo } from './market.demo'; // v1.2 market
import { seedSecurityDemo } from './security.demo'; // v1.2 security
import { seedGrowthDemo } from './growth.demo'; // v1.2 growth
import { seedMoney2Demo } from './money2.demo'; // v1.2 money
import { seedExpansionDemo } from './expansion.demo'; // v1.2 expansion

/**
 * Demo activity generated through the real services (so the ledger, events,
 * KPIs and timelines are all consistent). Each step is idempotent.
 */
export async function runDemoSteps(app: INestApplicationContext) {
  await seedOperationsDemo(app);
  await seedWorkforceDemo(app);
  await seedPlatformDemo(app);
  await seedIntegrityDemo(app);
  await seedMoneyDemo(app);
  await seedIntakeDemo(app);
  await seedCustomerDemo(app); // v1.2 customer
  await seedMarketDemo(app); // v1.2 market
  await seedSecurityDemo(app); // v1.2 security
  await seedGrowthDemo(app); // v1.2 growth
  await seedMoney2Demo(app); // v1.2 money
  await seedExpansionDemo(app); // v1.2 expansion
}

/** CLI entry (npm run db:seed): boots its own application context. */
export async function runDemo() {
  const app = await NestFactory.createApplicationContext(AppModule, { logger: ['error', 'warn'] });
  try {
    await runDemoSteps(app);
  } finally {
    await app.close();
  }
}
