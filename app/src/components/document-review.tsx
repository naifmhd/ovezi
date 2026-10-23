import { useRef, useState } from 'react';
import { Image } from 'expo-image';
import { Platform, StyleSheet, View } from 'react-native';
import { FormField } from '@/components/auth/form-field';
import { PrimaryButton } from '@/components/auth/primary-button';
import { ExpenseEditorSheet } from '@/components/expense-editor-controls';
import { CurrencyPicker } from '@/components/currency-picker';
import { ThemedText } from '@/components/themed-text';
import { HeaderAction } from '@/components/ui/header-action';
import { Disclosure } from '@/components/ui/disclosure';
import { currencyFractionDigits, formatMoney, parseDecimalToInteger } from '@/lib/format';
import { openDocument, type DocumentScan, type ExpenseDocument, type ReviewedScan, type ScanResult } from '@/lib/expense-documents-api';

export function DocumentReview({ doc, scan, token, defaultCurrency, onApply, onClose }: {
  doc: ExpenseDocument; scan: DocumentScan & { result: ScanResult }; token: string; defaultCurrency: string;
  onApply: (value: ReviewedScan) => void; onClose: () => void;
}) {
  const result = scan.result;
  const [description, setDescription] = useState(result.merchant ?? '');
  const [amount, setAmount] = useState(result.total ?? '');
  const [currency, setCurrency] = useState(result.currency ?? defaultCurrency);
  const [date, setDate] = useState(result.date ?? '');
  const [items, setItems] = useState(result.items);
  const [adjustments, setAdjustments] = useState(result.adjustments);
  const [paid, setPaid] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [visible, setVisible] = useState(true);
  const pendingReview = useRef<ReviewedScan | null>(null);
  const digits = currencyFractionDigits(currency);
  const total = parseDecimalToInteger(amount, digits);
  const itemAmounts = items.map(item => parseDecimalToInteger(item.amount ?? '', digits));
  const chargeAmounts = adjustments.map(row => {
    const value = (row.amount ?? '').trim();
    const minor = parseDecimalToInteger(value.replace(/^-/, ''), digits);
    return minor === null ? null : value.startsWith('-') ? -minor : minor;
  });
  const itemizedTotal = itemAmounts.every(value => value !== null) && chargeAmounts.every(value => value !== null)
    ? itemAmounts.reduce<number>((sum, value) => sum + value!, 0) + chargeAmounts.reduce<number>((sum, value) => sum + value!, 0) : null;
  const difference = total !== null && itemizedTotal !== null ? total - itemizedTotal : null;
  function finish(review: ReviewedScan) {
    // Wait for this native sheet to dismiss before the form opens item assignment.
    if (Platform.OS === 'ios') { pendingReview.current = review; setVisible(false); }
    else { onApply(review); onClose(); }
  }
  function apply(withItems: boolean) {
    setError(null);
    const digits = currencyFractionDigits(currency), total = parseDecimalToInteger(amount, digits);
    if (!description.trim() || !total || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return setError('Confirm the description, date, currency and positive total.');
    if (!paid) return setError('Confirm that this records a payment that has happened.');
    if (result.document_type === 'credit_note') return setError('Credit notes can be attached, but need manual expense review.');
    try {
      const parsedItems = items.map(item => {
        const minor = parseDecimalToInteger(item.amount ?? '', digits);
        if (!item.label.trim() || !minor) throw new Error('Check each item label and positive amount.');
        return { label: item.label.trim(), quantity: item.quantity, amount_minor: minor, weights: [] };
      });
      const parsedAdjustments = adjustments.map(row => {
        const negative = row.amount?.trim().startsWith('-');
        const minor = parseDecimalToInteger((row.amount ?? '').trim().replace(/^-/, ''), digits);
        if (!row.label.trim() || minor === null) throw new Error('Check the charges and discounts. Use a minus sign for discounts.');
        return { label: row.label.trim(), amount_minor: negative ? -minor : minor };
      });
      if (withItems && (!parsedItems.length || parsedItems.reduce((sum, item) => sum + item.amount_minor, 0) + parsedAdjustments.reduce((sum, item) => sum + item.amount_minor, 0) !== total)) {
        throw new Error('Items and adjustments do not match the total. Correct them, or use the total with a normal split.');
      }
      finish({ documentId: doc.id, scanId: scan.id, category: result.category, description: description.trim(), amount, currency, date, paymentConfirmed: true,
        itemSplit: withItems ? { currency_code: currency, items: parsedItems, adjustments: parsedAdjustments, adjustment_split: 'proportional' } : null });
    } catch (e) { if (!withItems) finish({ documentId: doc.id, scanId: scan.id, category: result.category, description, amount, currency, date, paymentConfirmed: true, itemSplit: null }); else setError((e as Error).message); }
  }
  return <ExpenseEditorSheet title="Review document" visible={visible} onClose={onClose} onDismiss={() => {
    if (pendingReview.current) { const review = pendingReview.current; pendingReview.current = null; onApply(review); onClose(); }
  }}>
    <ThemedText themeColor="textSecondary">Check these details against the receipt before saving the expense.</ThemedText>
    <ThemedText style={styles.merchant}>{description || 'Add a receipt description'}</ThemedText>
    <ThemedText style={styles.total}>{total !== null ? formatMoney(total, currency) : 'Check the receipt total'}</ThemedText>
    <ThemedText themeColor="textSecondary">{date || 'Date not detected'} · {items.length} {items.length === 1 ? 'item' : 'items'}</ThemedText>
    {doc.mime_type.startsWith('image/') ? <Image accessibilityLabel="Original receipt" source={{ uri: doc.url, headers: { Authorization: `Bearer ${token}` } }} contentFit="contain" style={styles.preview} /> : null}
    <HeaderAction onPress={() => { void openDocument(token, doc).catch(e => setError(e.message)); }}><ThemedText themeColor="interactive">Open original document</ThemedText></HeaderAction>
    {result.warnings.map((warning, index) => <ThemedText key={index} themeColor="warning">{warning}</ThemedText>)}
    {!result.currency ? <ThemedText themeColor="warning">Currency wasn’t detected. Confirm the suggested currency.</ThemedText> : null}
    {result.amount_due || result.amount_paid ? <ThemedText themeColor="textSecondary">Printed paid: {result.amount_paid ?? 'Unknown'} · Amount due: {result.amount_due ?? 'Unknown'}</ThemedText> : null}
    {result.category ? <ThemedText themeColor="textSecondary">Category · {result.category}</ThemedText> : null}
    <Disclosure title="Edit expense details" initiallyOpen={!description || !date || !amount || !result.currency}>
    <FormField label="Receipt description" value={description} onChangeText={setDescription} maxLength={255} />
    <CurrencyPicker label="Receipt currency" value={currency} onChange={value => setCurrency(value ?? defaultCurrency)} />
    <FormField label="Receipt total" value={amount} onChangeText={setAmount} keyboardType="decimal-pad" />
    <FormField label="Receipt date (YYYY-MM-DD)" value={date} onChangeText={setDate} maxLength={10} placeholder="YYYY-MM-DD" />
    </Disclosure>
    <ThemedText style={styles.heading}>Items</ThemedText>
    {items.map((item, index) => <Disclosure key={index} title={`${item.label || `Item ${index + 1}`} · ${itemAmounts[index] !== null ? formatMoney(itemAmounts[index]!, currency) : 'Check amount'}`} initiallyOpen={!item.label || !item.amount}>
      <FormField label={`Item ${index + 1}`} value={item.label} onChangeText={label => setItems(rows => rows.map((row, i) => i === index ? { ...row, label } : row))} />
      <FormField label={`Item ${index + 1} amount`} value={item.amount ?? ''} keyboardType="decimal-pad" onChangeText={amount => setItems(rows => rows.map((row, i) => i === index ? { ...row, amount } : row))} />
      <FormField label={`Item ${index + 1} quantity`} value={item.quantity ?? ''} onChangeText={quantity => setItems(rows => rows.map((row, i) => i === index ? { ...row, quantity } : row))} />
      <ThemedText themeColor="textSecondary">Page {item.page} · {item.evidence || 'Verify against the original'}</ThemedText>
      <HeaderAction onPress={() => setItems(rows => rows.filter((_, i) => i !== index))}><ThemedText themeColor="danger">Remove item {index + 1}</ThemedText></HeaderAction>
    </Disclosure>)}
    <HeaderAction onPress={() => setItems(rows => [...rows, { label: '', amount: '', quantity: '1', page: scan.first_page, evidence: '' }])}><ThemedText themeColor="interactive">Add missing item</ThemedText></HeaderAction>
    <ThemedText style={styles.heading}>Charges and discounts</ThemedText>
    <ThemedText themeColor="textSecondary">Include only amounts not already in the items. Use a minus sign for discounts. Inclusive tax must not be added again.</ThemedText>
    {adjustments.map((row, index) => <Disclosure key={index} title={`${row.label || `Adjustment ${index + 1}`} · ${chargeAmounts[index] !== null ? formatMoney(chargeAmounts[index]!, currency) : 'Check amount'}`} initiallyOpen={!row.label || !row.amount}>
      <FormField label={`Adjustment ${index + 1}`} value={row.label} onChangeText={label => setAdjustments(rows => rows.map((row, i) => i === index ? { ...row, label } : row))} />
      <FormField label={`Adjustment ${index + 1} amount`} value={row.amount ?? ''} keyboardType="numbers-and-punctuation" onChangeText={amount => setAdjustments(rows => rows.map((row, i) => i === index ? { ...row, amount } : row))} />
      <HeaderAction onPress={() => setAdjustments(rows => rows.filter((_, i) => i !== index))}><ThemedText themeColor="danger">Remove adjustment {index + 1}</ThemedText></HeaderAction>
    </Disclosure>)}
    <HeaderAction onPress={() => setAdjustments(rows => [...rows, { label: '', amount: '' }])}><ThemedText themeColor="interactive">Add charge or discount</ThemedText></HeaderAction>
    {items.length ? <View accessibilityLiveRegion="polite" style={styles.reconciliation}>
      <ThemedText style={{ fontWeight: '600' }}>Items and charges · {itemizedTotal !== null ? formatMoney(itemizedTotal, currency) : 'Check amounts'}</ThemedText>
      <ThemedText themeColor={difference === 0 ? 'positive' : 'warning'}>{difference === 0 ? 'Matches receipt total' : difference !== null ? `${formatMoney(Math.abs(difference), currency)} ${difference > 0 ? 'still to account for' : 'over the receipt total'}. Correct the items or use the total only.` : 'Check item and charge amounts before splitting by items.'}</ThemedText>
    </View> : null}
    <HeaderAction accessibilityRole="checkbox" accessibilityState={{ checked: paid }} onPress={() => setPaid(value => !value)}>
      <ThemedText themeColor="interactive">{paid ? 'Selected · ' : ''}I confirm this records a payment that has happened</ThemedText>
    </HeaderAction>
    {error ? <ThemedText accessibilityLiveRegion="polite" themeColor="danger">{error}</ThemedText> : null}
    <PrimaryButton label={items.length ? 'Split by items' : 'Use total and details'} onPress={() => apply(items.length > 0)} />
    {items.length ? <HeaderAction onPress={() => apply(false)}><ThemedText themeColor="interactive">Use total and details</ThemedText></HeaderAction> : null}
  </ExpenseEditorSheet>;
}
const styles = StyleSheet.create({ preview: { height: 180, width: '100%' }, merchant: { fontSize: 20, lineHeight: 28, fontWeight: '600' }, total: { fontSize: 32, lineHeight: 40, fontWeight: '500', fontVariant: ['tabular-nums'] }, heading: { fontSize: 17, fontWeight: '600', marginTop: 16 }, reconciliation: { gap: 6, paddingVertical: 12 } });
