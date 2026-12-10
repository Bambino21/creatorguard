import { defineConfig } from 'vitest/config';

/*
 * Add to package.json scripts to run unit tests continuously:
 * "test": "vitest"
 */
export default defineConfig({
  test: {
    environment: 'node',
    include: [
      'tests/auditor.spec.ts',
      'tests/brand-deal-tracker.spec.ts',
      'tests/bounded-batch.spec.ts',
      'tests/contract-review-routes.spec.ts',
      'tests/contract-reminder-schedule.spec.ts',
      'tests/cors-middleware.spec.ts',
      'tests/firebase-admin-config.spec.ts',
      'tests/disclosures.spec.ts',
      'tests/email-notification-service.spec.ts',
      'tests/disclosure-routes.spec.ts',
      'tests/firestore-rules.spec.ts',
      'tests/immediate-processing-routes.spec.ts',
      'tests/link-checker.spec.ts',
      'tests/mass-audit-extraction.spec.ts',
      'tests/store-scrapers.spec.ts',
      'tests/url-validation.spec.ts',
      'tests/video-platform.spec.ts',
      'tests/youtube-data-api.spec.ts',
      'tests/notification-service.spec.ts',
      'tests/pdf-report-generator.spec.ts',
      'tests/plan-policy.spec.ts',
      'tests/safe-http.spec.ts',
      'tests/stripe-routes.spec.ts',
      'tests/stripe-payment-service.spec.ts',
    ],
  },
});
