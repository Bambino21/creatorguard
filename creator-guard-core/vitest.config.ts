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
      'tests/contract-review-routes.spec.ts',
      'tests/cors-middleware.spec.ts',
      'tests/firebase-admin-config.spec.ts',
      'tests/disclosures.spec.ts',
      'tests/disclosure-routes.spec.ts',
      'tests/firestore-rules.spec.ts',
      'tests/immediate-processing-routes.spec.ts',
      'tests/link-checker.spec.ts',
      'tests/store-scrapers.spec.ts',
      'tests/url-validation.spec.ts',
      'tests/video-platform.spec.ts',
      'tests/youtube-data-api.spec.ts',
      'tests/notification-service.spec.ts',
      'tests/pdf-report-generator.spec.ts',
      'tests/stripe-routes.spec.ts',
      'tests/stripe-payment-service.spec.ts',
    ],
  },
});
