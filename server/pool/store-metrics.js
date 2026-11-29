/** One metrics projection for both coordinator stores. The adapter supplies cheap counts directly. */
function countBy(values, field) {
  const counts = {};
  for (const value of values) {
    const key = value[field] || 'unknown';
    counts[key] = Number(counts[key] || 0) + 1;
  }
  return counts;
}

export function poolStoreMetrics({ providers, jobs, assignments, receipts, researchRecords, reputations,
  adapterPublications, adapterCanaryPublications, commitments, reveals, poolEvents, pointsEvents, auditChallenges }) {
  return {
    providers: providers.length,
    providerStatus: countBy(providers, 'status'),
    jobs: jobs.length,
    jobStatus: countBy(jobs, 'status'),
    assignments: assignments.length,
    assignmentStatus: countBy(assignments, 'status'),
    receipts: receipts.length,
    researchRecords: researchRecords.length,
    researchRecordKinds: countBy(researchRecords, 'kind'),
    adapterPublications,
    adapterCanaryPublications,
    commitments,
    reveals,
    poolEvents,
    verifierAcceptedReceipts: receipts.filter(receipt => receipt.verifierDecision?.accepted).length,
    pointsEvents,
    auditChallenges,
    routingBlockedProviders: reputations.filter(reputation => reputation.routingBlocked).length,
    generatedAt: new Date().toISOString()
  };
}
