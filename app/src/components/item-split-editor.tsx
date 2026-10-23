import { useState } from 'react';
import { View } from 'react-native';
import { ExpenseEditorSheet } from '@/components/expense-editor-controls';
import { FormField } from '@/components/auth/form-field';
import { PrimaryButton } from '@/components/auth/primary-button';
import { ThemedText } from '@/components/themed-text';
import { HeaderAction } from '@/components/ui/header-action';
import { currencyFractionDigits, formatMoney, minorAmountInput, parseDecimalToInteger } from '@/lib/format';
import type { ItemSplit } from '@/lib/expense-documents-api';
import { calculateItemSplit } from '@/lib/item-split';

export function ItemSplitEditor({ split, participants, total, currency, onApply, onClose }: {
  split: ItemSplit; participants: { key: string; name: string }[]; total: number; currency: string;
  onApply: (split: ItemSplit, amounts: Record<string, number>) => void; onClose: () => void;
}) {
  const [draft, setDraft] = useState(split);
  const [inputs, setInputs] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  let preview: Record<string, number> | null = null, previewError: string | null = null;
  try { preview = calculateItemSplit(draft, total, participants.map(p => p.key)); } catch (e) { previewError = (e as Error).message; }
  const digits = currencyFractionDigits(currency);
  function updateItem(index: number, change: Partial<ItemSplit['items'][number]>) {
    setDraft(current => ({ ...current, items: current.items.map((item, i) => i === index ? { ...item, ...change } : item) }));
  }
  function money(value: string, signed = false) {
    const negative = signed && value.trim().startsWith('-');
    const amount = parseDecimalToInteger(value.trim().replace(/^-/, ''), digits);
    return amount === null || (!signed && value.trim().startsWith('-')) ? NaN : negative ? -amount : amount;
  }
  return <ExpenseEditorSheet title="Split by items" visible onClose={onClose}>
    <ThemedText themeColor="textSecondary">Choose who shares each item. Use shares or units, such as 1 and 2 for a three-item line. Payment contributions stay separate.</ThemedText>
    {draft.items.map((item, index) => <View key={index} style={{ gap: 10, paddingVertical: 12 }}>
      <FormField label={`Item ${index + 1} name`} value={item.label} maxLength={255} onChangeText={label => updateItem(index, { label })} />
      <FormField label={`Item ${index + 1} total`} keyboardType="decimal-pad" value={inputs[`item:${index}`] ?? (Number.isFinite(item.amount_minor) ? minorAmountInput(item.amount_minor, currency) : '')} onChangeText={value => {
        setInputs(current => ({ ...current, [`item:${index}`]: value })); updateItem(index, { amount_minor: money(value) });
      }} />
      <FormField label={`Item ${index + 1} printed quantity`} value={item.quantity ?? ''} maxLength={30} onChangeText={quantity => updateItem(index, { quantity })} />
      <HeaderAction onPress={() => { setInputs({}); updateItem(index, { weights: participants.map(p => ({ key: p.key, weight: 1 })) }); }}><ThemedText themeColor="interactive">Share item {index + 1} with everyone</ThemedText></HeaderAction>
      {participants.map(person => {
        const selected = item.weights.find(w => w.key === person.key);
        return <View key={person.key} style={{ gap: 6 }}>
          <HeaderAction accessibilityLabel={`${person.name} shares item ${index + 1}`} accessibilityRole="checkbox" accessibilityState={{ checked: !!selected }} onPress={() => {
            setInputs(current => { const next = { ...current }; delete next[`weight:${index}:${person.key}`]; return next; });
            updateItem(index, { weights: [...item.weights.filter(w => w.key !== person.key), ...(selected ? [] : [{ key: person.key, weight: 1 }])].sort((a, b) => participants.findIndex(p => p.key === a.key) - participants.findIndex(p => p.key === b.key)) });
          }}>
            <ThemedText themeColor={selected ? 'interactive' : 'textSecondary'}>{selected ? 'Selected · ' : ''}{person.name}</ThemedText>
          </HeaderAction>
          {selected ? <FormField label={`${person.name} shares for item ${index + 1}`} keyboardType="number-pad" value={inputs[`weight:${index}:${person.key}`] ?? String(selected.weight)} onChangeText={value => {
            setInputs(current => ({ ...current, [`weight:${index}:${person.key}`]: value }));
            updateItem(index, { weights: item.weights.map(w => w.key === person.key ? { ...w, weight: /^\d+$/.test(value) ? Number(value) : 0 } : w) });
          }} /> : null}
        </View>;
      })}
      {!item.weights.length ? <ThemedText themeColor="warning">Not assigned</ThemedText> : null}
      <HeaderAction onPress={() => { setInputs({}); setDraft(current => ({ ...current, items: current.items.filter((_, i) => i !== index) })); }}><ThemedText themeColor="danger">Remove item {index + 1}</ThemedText></HeaderAction>
    </View>)}
    {draft.items.length < 100 ? <HeaderAction onPress={() => setDraft(current => ({ ...current, items: [...current.items, { label: '', quantity: '1', amount_minor: 0, weights: [] }] }))}><ThemedText themeColor="interactive">Add item</ThemedText></HeaderAction> : null}
    <ThemedText style={{ fontWeight: '600' }}>Shared charges and discounts</ThemedText>
    <ThemedText themeColor="textSecondary">Only include charges outside the item totals. Use a minus sign for discounts.</ThemedText>
    {draft.adjustments.map((row, index) => <View key={index} style={{ gap: 10 }}>
      <FormField label={`Adjustment ${index + 1} name`} value={row.label} maxLength={100} onChangeText={label => setDraft(current => ({ ...current, adjustments: current.adjustments.map((value, i) => i === index ? { ...value, label } : value) }))} />
      <FormField label={`Adjustment ${index + 1} total`} value={inputs[`adjustment:${index}`] ?? (Number.isFinite(row.amount_minor) ? `${row.amount_minor < 0 ? '-' : ''}${minorAmountInput(Math.abs(row.amount_minor), currency)}` : '')} keyboardType="numbers-and-punctuation" onChangeText={value => {
        setInputs(current => ({ ...current, [`adjustment:${index}`]: value }));
        setDraft(current => ({ ...current, adjustments: current.adjustments.map((row, i) => i === index ? { ...row, amount_minor: money(value, true) } : row) }));
      }} />
      <HeaderAction onPress={() => { setInputs({}); setDraft(current => ({ ...current, adjustments: current.adjustments.filter((_, i) => i !== index) })); }}><ThemedText themeColor="danger">Remove adjustment {index + 1}</ThemedText></HeaderAction>
    </View>)}
    {draft.adjustments.length < 20 ? <HeaderAction onPress={() => setDraft(current => ({ ...current, adjustments: [...current.adjustments, { label: '', amount_minor: 0 }] }))}><ThemedText themeColor="interactive">Add charge or discount</ThemedText></HeaderAction> : null}
    {draft.adjustments.length ? <HeaderAction onPress={() => setDraft(d => ({ ...d, adjustment_split: d.adjustment_split === 'equal' ? 'proportional' : 'equal' }))}>
      <ThemedText themeColor="interactive">Allocation: {draft.adjustment_split === 'equal' ? 'Equally among item owners' : 'Proportional to items'} · Change</ThemedText>
    </HeaderAction> : null}
    {preview ? participants.map(person => <ThemedText key={person.key}>{person.name} · {formatMoney(preview![person.key], currency)}</ThemedText>) : <ThemedText themeColor="warning">{previewError}</ThemedText>}
    {error ? <ThemedText themeColor="danger">{error}</ThemedText> : null}
    <PrimaryButton label="Use item split" onPress={() => {
      if (draft.currency_code !== currency) return setError('The currency changed. Review the receipt item amounts again.');
      try { const amounts = calculateItemSplit(draft, total, participants.map(p => p.key)); onApply(draft, amounts); onClose(); }
      catch (e) { setError((e as Error).message); }
    }} />
  </ExpenseEditorSheet>;
}
