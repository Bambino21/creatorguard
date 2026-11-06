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
      'tests/notification-service.spec.ts',
      'tests/pdf-report-generator.spec.ts',
      'tests/stripe-routes.spec.ts',
      'tests/stripe-payment-service.spec.ts',
    ],
  },
});
