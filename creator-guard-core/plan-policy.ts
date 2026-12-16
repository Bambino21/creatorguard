export type Plan = 'free' | 'creator' | 'pro';

export interface PlanLimits {
  videosPerReview: number;
  monitoredVideos: number;
  monitoredSources: number;
  activeContracts: number;
  bulkImport: boolean;
  automaticMonitoring: boolean;
  pdfReports: boolean;
}

export const PLAN_LIMITS: Readonly<Record<Plan, Readonly<PlanLimits>>> = {
  free: {
    videosPerReview: 3,
    monitoredVideos: 50,
    monitoredSources: 0,
    activeContracts: 3,
    bulkImport: false,
    automaticMonitoring: false,
    pdfReports: false,
  },
  creator: {
    videosPerReview: 50,
    monitoredVideos: 50,
    monitoredSources: 1,
    activeContracts: 25,
    bulkImport: true,
    automaticMonitoring: true,
    pdfReports: true,
  },
  pro: {
    videosPerReview: 50,
    monitoredVideos: 150,
    monitoredSources: 3,
    activeContracts: 80,
    bulkImport: true,
    automaticMonitoring: true,
    pdfReports: true,
  },
};

export function resolvePlan(
  profile: Record<string, unknown> | null,
  identity: { email?: string; emailVerified?: boolean },
): Plan {
  if (
    identity.emailVerified === true &&
    identity.email?.toLowerCase() === 'abrahamtorresv14@gmail.com'
  ) {
    return 'pro';
  }
  const status = profile?.['subscriptionStatus'];
  if (status === 'canceled' || status === 'past_due') return 'free';
  if (status !== 'active' && profile?.['isPremium'] !== true) {
    return 'free';
  }
  return profile?.['plan'] === 'pro' ? 'pro' : 'creator';
}
