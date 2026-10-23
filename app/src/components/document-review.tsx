import { useState } from 'react';
import { Image } from 'expo-image';
import { StyleSheet, View } from 'react-native';
import { FormField } from '@/components/auth/form-field';
import { PrimaryButton } from '@/components/auth/primary-button';
import { ExpenseEditorSheet } from '@/components/expense-editor-controls';
import { CurrencyPicker } from '@/components/currency-picker';
import { ThemedText } from '@/components/themed-text';
import { HeaderAction } from '@/components/ui/header-action';
import { currencyFractionDigits, parseDecimalToInteger } from '@/lib/format';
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
      onApply({ documentId: doc.id, scanId: scan.id, category: result.category, description: description.trim(), amount, currency, date, paymentConfirmed: true,
        itemSplit: withItems ? { currency_code: currency, items: parsedItems, adjustments: parsedAdjustments, adjustment_split: 'proportional' } : null });
      onClose();
    } catch (e) { if (!withItems) { onApply({ documentId: doc.id, scanId: scan.id, category: result.category, description, amount, currency, date, paymentConfirmed: true, itemSplit: null }); onClose(); } else setError((e as Error).message); }
  }
  return <ExpenseEditorSheet title="Review document" visible onClose={onClose}>
    <ThemedText themeColor="textSecondary">Check the original before using these suggestions. Nothing changes until you save the expense.</ThemedText>
    {doc.mime_type.startsWith('image/') ? <Image accessibilityLabel="Original receipt" source={{ uri: doc.url, headers: { Authorization: `Bearer ${token}` } }} contentFit="contain" style={styles.preview} /> : null}
    <HeaderAction onPress={() => { void openDocument(token, doc).catch(e => setError(e.message)); }}><ThemedText themeColor="interactive">Open original document</ThemedText></HeaderAction>
    {result.warnings.map((warning, index) => <ThemedText key={index} themeColor="warning">{warning}</ThemedText>)}
    {!result.currency ? <ThemedText themeColor="warning">Currency wasn’t detected. Confirm the suggested currency.</ThemedText> : null}
    {result.amount_due || result.amount_paid ? <ThemedText themeColor="textSecondary">Printed paid: {result.amount_paid ?? 'Unknown'} · Amount due: {result.amount_due ?? 'Unknown'}. Confirm which payment you are recording.</ThemedText> : null}
    {result.category ? <ThemedText themeColor="textSecondary">Suggested category: {result.category}. You can change it in the expense form.</ThemedText> : null}
    <FormField label="Receipt description" value={description} onChangeText={setDescription} maxLength={255} />
    <CurrencyPicker label="Receipt currency" value={currency} onChange={value => setCurrency(value ?? defaultCurrency)} />
    <FormField label="Receipt total" value={amount} onChangeText={setAmount} keyboardType="decimal-pad" />
    <FormField label="Receipt date (YYYY-MM-DD)" value={date} onChangeText={setDate} maxLength={10} placeholder="YYYY-MM-DD" />
    <ThemedText style={styles.heading}>Items</ThemedText>
    {items.map((item, index) => <View key={index} style={styles.line}>
      <FormField label={`Item ${index + 1}`} value={item.label} onChangeText={label => setItems(rows => rows.map((row, i) => i === index ? { ...row, label } : row))} />
      <FormField label={`Item ${index + 1} amount`} value={item.amount ?? ''} keyboardType="decimal-pad" onChangeText={amount => setItems(rows => rows.map((row, i) => i === index ? { ...row, amount } : row))} />
      <FormField label={`Item ${index + 1} quantity`} value={item.quantity ?? ''} onChangeText={quantity => setItems(rows => rows.map((row, i) => i === index ? { ...row, quantity } : row))} />
      <ThemedText themeColor="textSecondary">Page {item.page} · {item.evidence || 'Verify against the original'}</ThemedText>
      <HeaderAction onPress={() => setItems(rows => rows.filter((_, i) => i !== index))}><ThemedText themeColor="danger">Remove item {index + 1}</ThemedText></HeaderAction>
    </View>)}
    <HeaderAction onPress={() => setItems(rows => [...rows, { label: '', amount: '', quantity: '1', page: scan.first_page, evidence: '' }])}><ThemedText themeColor="interactive">Add missing item</ThemedText></HeaderAction>
    <ThemedText style={styles.heading}>Charges and discounts</ThemedText>
    <ThemedText themeColor="textSecondary">Include only amounts not already in the items. Use a minus sign for discounts. Inclusive tax must not be added again.</ThemedText>
    {adjustments.map((row, index) => <View key={index} style={styles.line}>
      <FormField label={`Adjustment ${index + 1}`} value={row.label} onChangeText={label => setAdjustments(rows => rows.map((row, i) => i === index ? { ...row, label } : row))} />
      <FormField label={`Adjustment ${index + 1} amount`} value={row.amount ?? ''} keyboardType="numbers-and-punctuation" onChangeText={amount => setAdjustments(rows => rows.map((row, i) => i === index ? { ...row, amount } : row))} />
      <HeaderAction onPress={() => setAdjustments(rows => rows.filter((_, i) => i !== index))}><ThemedText themeColor="danger">Remove adjustment {index + 1}</ThemedText></HeaderAction>
    </View>)}
    <HeaderAction onPress={() => setAdjustments(rows => [...rows, { label: '', amount: '' }])}><ThemedText themeColor="interactive">Add charge or discount</ThemedText></HeaderAction>
    <HeaderAction accessibilityRole="checkbox" accessibilityState={{ checked: paid }} onPress={() => setPaid(value => !value)}>
      <ThemedText themeColor="interactive">{paid ? 'Selected · ' : ''}I confirm this records a payment that has happened</ThemedText>
    </HeaderAction>
    {error ? <ThemedText accessibilityLiveRegion="polite" themeColor="danger">{error}</ThemedText> : null}
    <PrimaryButton label="Use total and details" onPress={() => apply(false)} />
    {items.length ? <HeaderAction onPress={() => apply(true)}><ThemedText themeColor="interactive">Use details and split by items</ThemedText></HeaderAction> : null}
  </ExpenseEditorSheet>;
}
const styles = StyleSheet.create({ preview: { height: 240, width: '100%' }, heading: { fontSize: 17, fontWeight: '600', marginTop: 16 }, line: { gap: 10, marginBottom: 12 } });
