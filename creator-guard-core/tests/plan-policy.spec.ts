import { describe, expect, it } from 'vitest';
import { PLAN_LIMITS, resolvePlan } from '../plan-policy';

describe('plan policy', () => {
  it('sets limits for reviews, monitored content, sources and active contracts', () => {
    expect(PLAN_LIMITS.free).toMatchObject({
      videosPerReview: 3, monitoredVideos: 50, monitoredSources: 0, activeContracts: 3,
      bulkImport: false, automaticMonitoring: false, pdfReports: false,
    });
    expect(PLAN_LIMITS.creator).toMatchObject({
      videosPerReview: 50, monitoredVideos: 50, monitoredSources: 1, activeContracts: 25,
      bulkImport: true, automaticMonitoring: true, pdfReports: true,
    });
    expect(PLAN_LIMITS.pro).toMatchObject({
      videosPerReview: 50, monitoredVideos: 150, monitoredSources: 3, activeContracts: 80,
      bulkImport: true, automaticMonitoring: true, pdfReports: true,
    });
  });

  it('treats existing active Premium subscribers as creator', () => {
    expect(resolvePlan({ isPremium: true }, {})).toBe('creator');
    expect(resolvePlan({ subscriptionStatus: 'active' }, {})).toBe('creator');
    expect(resolvePlan({ isPremium: true, plan: 'pro' }, {})).toBe('pro');
  });

  it('does not grant a paid plan from a plan name alone', () => {
    expect(resolvePlan({ plan: 'pro', isPremium: false, subscriptionStatus: 'canceled' }, {}))
      .toBe('free');
    expect(resolvePlan({ plan: 'pro', isPremium: true, subscriptionStatus: 'past_due' }, {}))
      .toBe('free');
    expect(resolvePlan(null, {})).toBe('free');
  });

  it('requires a verified email for administrator access', () => {
    const email = 'ABRAHAMTORRESV14@GMAIL.COM';
    expect(resolvePlan(null, { email, emailVerified: true })).toBe('pro');
    expect(resolvePlan(null, { email, emailVerified: false })).toBe('free');
    expect(resolvePlan(null, { email })).toBe('free');
  });
});
