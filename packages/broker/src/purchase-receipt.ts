// Internal broker price receipt, not an outward Outcome's agent-supplied evidence facts.
// No socket method accepts or writes this type. Only a validated trusted-host observation creates it.
import type { OutwardActionInput } from '@tallis/contracts';
import type { LivePurchaseEvidence } from './broker.ts';
import { authorityAction } from './authority-action.ts';
export interface PurchaseReceipt { source: 'broker-purchase@1'; tenantId: string; stepId: string; actionSha256: string; evidence: LivePurchaseEvidence }
export const purchaseReceiptId = (action: OutwardActionInput) => authorityAction(action).id;
export function validPurchaseEvidence(e: LivePurchaseEvidence | null | undefined, tenantId: string, action: OutwardActionInput, now: number): e is LivePurchaseEvidence {
  const age = now - Date.parse(e?.capturedAt ?? '');
  return !!e && e.source === 'live' && e.tenantId === tenantId && e.canonicalUrl === action.canonicalUrl
    && e.snapshotId === action.snapshotId && e.formSha256 === action.web?.formSha256 && age >= 0 && age <= 120_000
    && e.available === true && typeof e.variant === 'string' && Number.isFinite(e.amount) && e.amount >= 0
    && Number.isSafeInteger(Math.round(e.amount * 100)) && Math.abs(e.amount * 100 - Math.round(e.amount * 100)) < 1e-6 && /^[A-Z]{3}$/.test(e.currency);
}
export function purchaseEvidenceFromReceipt(receipt: PurchaseReceipt | null, tenantId: string, action: OutwardActionInput, now: number): LivePurchaseEvidence | null {
  const step = authorityAction(action);
  return receipt?.source === 'broker-purchase@1' && receipt.tenantId === tenantId && receipt.stepId === step.id
    && receipt.actionSha256 === step.actionSha256 && validPurchaseEvidence(receipt.evidence, tenantId, action, now)
    ? structuredClone(receipt.evidence) : null;
}
