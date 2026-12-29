// Works out how full a thread's context window is from what its agent reported (api.t3.agent),
// by the same rules as T3 Code's own thread details card.
const number = (value) => (typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null);
const time = (value) => Date.parse(value ?? "") || 0;

/** A thread forked from another starts with that one's context, until its own agent reports. */
function forkedUsage({ thread, contextTransfers = [] }) {
  const { forkedFrom, modelSelection } = thread;
  if (forkedFrom?.type !== "run") return null;
  return contextTransfers.find((transfer) => transfer.type === "fork" && transfer.targetThreadId === thread.id
    && transfer.sourceThreadId === forkedFrom.threadId && transfer.sourcePoint?.runId === forkedFrom.runId
    && transfer.sourceProviderInstanceId === modelSelection?.instanceId
    && (transfer.status === "pending" || transfer.resolution?.strategy === "native_fork"))?.sourceTokenUsage ?? null;
}

/** { used, max } in tokens (max may be null), or null when nothing has been reported yet. */
export function contextUsage(agent) {
  if (!agent) return null;
  const { thread, runs = [], attempts = [], providerThreads = [], providerTurns = [], compactions = [] } = agent;
  const provider = providerThreads.find(({ id }) => id === thread.activeProviderThreadId);
  const reportOf = ({ usedTokens, maxTokens }, at) => ({ used: number(usedTokens), max: number(maxTokens), at: time(at) });

  // What a rewound run reported describes context the conversation no longer has.
  const rewound = new Set(runs.filter(({ status }) => status === "rolled_back").map(({ id }) => id));
  const dropped = new Set(attempts.filter(({ runId }) => rewound.has(runId)).map(({ id }) => id));

  let report = null;
  for (const { providerThreadId, runAttemptId, tokenUsage } of providerTurns) {
    // After a switch to another agent, the old one's numbers are about a conversation that is over.
    if (!tokenUsage || dropped.has(runAttemptId) || (provider && providerThreadId !== provider.id)) continue;
    const next = reportOf(tokenUsage, tokenUsage.updatedAt);
    if (!report || next.at >= report.at) report = next;
  }
  const own = provider?.contextUsage;
  if (!report && own) report = reportOf(own, provider.updatedAt);
  const forked = report ? null : forkedUsage(agent);
  if (forked) report = reportOf(forked, forked.updatedAt);

  const compaction = compactions.findLast((item) => item.status === "completed" && (!provider || item.providerThreadId == null || item.providerThreadId === provider.id));
  if (compaction && (!report || time(compaction.completedAt ?? compaction.updatedAt) > report.at)) {
    // The older report is about what the compaction threw away. Not every agent says what is left.
    report = { used: number(compaction.afterTokenCount), max: report?.max ?? number(own?.maxTokens) };
  }
  return report && report.used !== null ? { used: report.used, max: report.max || null } : null;
}

export const percentOf = ({ used, max }) => (max ? Math.min(100, Math.round((used / max) * 100)) : null);

export function shortTokens(count) {
  if (count < 1000) return String(count);
  if (count < 1_000_000) return `${Math.round(count / 1000)}k`;
  return `${(count / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`;
}
