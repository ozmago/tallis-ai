// Tallis delivers scheduled results from the native task ledger to the immutable creator's chat.
// A detached agent turn with no external destination needs no second, runtime channel delivery.
export function needsCronChatDelivery(job) {
  if (job?.payload?.kind !== 'agentTurn' || typeof job.sessionTarget !== 'string' || job.sessionTarget.trim().toLowerCase() !== 'isolated') return false;
  const delivery = job.delivery;
  if (delivery != null && (typeof delivery !== 'object' || Array.isArray(delivery))) return false;
  const mode = delivery?.mode;
  if (mode !== undefined && (typeof mode !== 'string' || mode.trim().toLowerCase() !== 'announce')) return false;
  // Preserve explicit destinations (including invalid input for the SDK to reject), webhook and current sessions.
  return !['channel', 'to', 'accountId', 'threadId'].some(key => delivery?.[key] != null);
}
