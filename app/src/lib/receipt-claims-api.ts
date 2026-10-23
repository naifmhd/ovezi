import { apiRequest } from '@/lib/api-client';
import type { ItemSplit } from '@/lib/expense-documents-api';

export type ClaimContext = { groupId: number; expenseId?: number; label: string };
export type ClaimSession = {
  id: string; group_id: number; expense_id: number | null; label: string; currency_code: string; total_minor: number;
  status: 'open' | 'closed' | 'expired'; revision: number; expires_at: string; url: string; item_split: ItemSplit;
  participants: { id: string; key: string; name: string; joined: boolean; submitted: boolean }[];
};
export function claimSnapshot(split: ItemSplit, total: number, context: ClaimContext, keys: string[]) {
  return { group_id: context.groupId, expense_id: context.expenseId ?? null, label: context.label.trim() || 'Receipt',
    currency_code: split.currency_code, total_minor: total, participant_keys: keys,
    item_split: { ...split, items: split.items.map(({ weights: _weights, ...item }) => item) } };
}
export function matchesClaimSnapshot(session: ClaimSession, split: ItemSplit, total: number, context: ClaimContext, keys: string[]) {
  return JSON.stringify(claimSnapshot(session.item_split, session.total_minor, { groupId: session.group_id, expenseId: session.expense_id ?? undefined, label: session.label }, session.participants.map(p => p.key)))
    === JSON.stringify(claimSnapshot(split, total, context, keys));
}
export async function createClaimSession(token: string, split: ItemSplit, total: number, context: ClaimContext, keys: string[]) {
  return (await apiRequest<{ data: ClaimSession }>('/receipt-claim-sessions', { token, method: 'POST',
    body: { ...claimSnapshot(split, total, context, keys), item_split: split } })).data;
}
export async function fetchClaimSession(token: string, id: string) {
  return (await apiRequest<{ data: ClaimSession }>(`/receipt-claim-sessions/${id}`, { token })).data;
}
export async function closeClaimSession(token: string, session: ClaimSession) {
  return (await apiRequest<{ data: ClaimSession }>(`/receipt-claim-sessions/${session.id}/close`, { token, method: 'POST', body: { revision: session.revision } })).data;
}
export async function revokeClaimSession(token: string, id: string) {
  return (await apiRequest<{ data: ClaimSession }>(`/receipt-claim-sessions/${id}`, { token, method: 'DELETE' })).data;
}
export async function resetClaimParticipant(token: string, id: string, person: string) {
  return (await apiRequest<{ data: ClaimSession }>(`/receipt-claim-sessions/${id}/participants/${person}`, { token, method: 'DELETE' })).data;
}
