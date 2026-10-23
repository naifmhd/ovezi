import type { ItemSplit } from '@/lib/expense-documents-api';

/** Mirrors the ledger's weighted rounding: the first assignee receives the remainder. */
function allocate(amount: number, weights: { key: string; weight: number }[]) {
  if (!weights.length || weights.some(w => !Number.isSafeInteger(w.weight) || w.weight <= 0 || w.weight > 1_000_000)) throw new Error('Assign each item to at least one person using positive shares.');
  if (new Set(weights.map(w => w.key)).size !== weights.length) throw new Error('Assign a person only once per item.');
  const total = weights.reduce((sum, w) => sum + BigInt(w.weight), 0n);
  const amounts = Object.fromEntries(weights.map(w => [w.key, Number(BigInt(amount) * BigInt(w.weight) / total)]));
  amounts[weights[0].key] += amount - Object.values(amounts).reduce((sum, value) => sum + value, 0);
  return amounts;
}
export function calculateItemSplit(split: ItemSplit, total: number, keys: string[]) {
  if (split.items.length > 100 || split.adjustments.length > 20) throw new Error('Too many items or adjustments.');
  if (!Number.isSafeInteger(total) || total <= 0) throw new Error('Enter a positive expense total.');
  if (!split.items.length) throw new Error('Add at least one item before splitting by items.');
  const amounts = Object.fromEntries(keys.map(key => [key, 0]));
  let subtotal = 0;
  for (const item of split.items) {
    if (!item.label.trim()) throw new Error('Enter a name for each item.');
    if (!Number.isSafeInteger(item.amount_minor) || item.amount_minor <= 0 || item.amount_minor > 1_000_000_000_000) throw new Error('Enter a positive amount for each item.');
    if (item.weights.some(w => !keys.includes(w.key))) throw new Error('An assigned person is no longer in this expense. Review the items.');
    for (const [key, amount] of Object.entries(allocate(item.amount_minor, item.weights))) amounts[key] += amount;
    subtotal += item.amount_minor;
  }
  const adjustments = split.adjustments.reduce((sum, row) => {
    if (!row.label.trim()) throw new Error('Enter a name for each charge or discount.');
    if (!Number.isSafeInteger(row.amount_minor) || Math.abs(row.amount_minor) > 1_000_000_000_000) throw new Error('Check the adjustment amounts.');
    return sum + row.amount_minor;
  }, 0);
  if (subtotal + adjustments !== total) throw new Error('Items and adjustments must match the expense total. Review the receipt details.');
  const weights = Object.entries(amounts).filter(([, amount]) => amount > 0).map(([key, amount]) => ({ key, weight: split.adjustment_split === 'equal' ? 1 : amount }));
  if (adjustments) for (const [key, amount] of Object.entries(allocate(Math.abs(adjustments), weights))) amounts[key] += adjustments < 0 ? -amount : amount;
  if (Object.values(amounts).some(amount => amount < 0)) throw new Error('A discount cannot make a share negative.');
  return amounts;
}
