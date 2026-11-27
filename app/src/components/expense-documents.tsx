import { router } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import * as DocumentPicker from 'expo-document-picker';
import * as ImagePicker from 'expo-image-picker';
import * as Crypto from 'expo-crypto';
import { ActivityIndicator, Platform, StyleSheet, View } from 'react-native';
import { SymbolView } from 'expo-symbols';
import { ThemedText } from '@/components/themed-text';
import { FormField } from '@/components/auth/form-field';
import { PrimaryButton } from '@/components/auth/primary-button';
import { ExpenseEditorSheet } from '@/components/expense-editor-controls';
import { HeaderAction } from '@/components/ui/header-action';
import { ActionSheet } from '@/components/ui/action-sheet';
import { AnimatedPressable } from '@/components/ui/animated-pressable';
import { Radius, Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { QueryErrorCard } from '@/components/query-error-card';
import { DocumentReview } from '@/components/document-review';
import { errorMessage } from '@/lib/api-client';
import { deleteDocument, fetchDocuments, fetchDocumentScan, openDocument, startDocumentScan, uploadDocument, type DocumentUpload, type ExpenseDocument, type ReviewedScan } from '@/lib/expense-documents-api';
import { useAuthStore } from '@/stores/auth-store';

export function ExpenseDocuments({ expenseId, documentIds = [], onDocumentsChange, onBusyChange, onApply, onReviewScan, canManage = true, initialScanId }: {
  expenseId?: number; documentIds?: number[]; onDocumentsChange?: (ids: number[]) => void;
  onBusyChange?: (busy: boolean) => void;
  onApply?: (review: ReviewedScan) => void; onReviewScan?: (scanId: number) => void;
  canManage?: boolean; initialScanId?: number;
}) {
  const theme = useTheme();
  const [sourceMenuOpen, setSourceMenuOpen] = useState(false);
  const [menuDoc, setMenuDoc] = useState<ExpenseDocument | null>(null);
  const afterMenuDismiss = useRef<(() => void) | null>(null);
  // iOS must finish dismissing a menu before presenting a picker or another sheet.
  function menuAction(action: () => void) {
    if (Platform.OS === 'ios') afterMenuDismiss.current = action;
    else action();
  }
  function menuDismissed() {
    const action = afterMenuDismiss.current;
    afterMenuDismiss.current = null;
    action?.();
  }
  const token = useAuthStore(s => s.token)!;
  const currency = useAuthStore(s => s.user?.default_currency_code) ?? 'MVR';
  const client = useQueryClient();
  const queryKey = ['expense-documents', expenseId ?? 'draft'];
  const query = useQuery({ queryKey, queryFn: () => fetchDocuments(token, expenseId),
    refetchInterval: query => query.state.data?.data.some(doc => (expenseId || documentIds.includes(doc.id)) && doc.scan && ['queued', 'processing'].includes(doc.scan.status)) ? 2000 : false });
  const documents = (query.data?.data ?? []).filter(doc => expenseId || documentIds.includes(doc.id));
  const [error, setError] = useState<string | null>(null);
  const [duplicateId, setDuplicateId] = useState<number | null>(null);
  const [removeId, setRemoveId] = useState<number | null>(null);
  const [readingDoc, setReadingDoc] = useState<ExpenseDocument | null>(null);
  const [scanSheetVisible, setScanSheetVisible] = useState(false);
  const reviewAfterScanDismiss = useRef(false);
  const [first, setFirst] = useState('1'), [last, setLast] = useState('1');
  const [scanId, setScanId] = useState(initialScanId ?? null);
  const [reviewOpen, setReviewOpen] = useState(!!initialScanId);
  const pendingUpload = useRef<{ file: DocumentUpload; key: string } | null>(null);
  const upload = useMutation({ mutationFn: async () => {
    if (!pendingUpload.current) throw new Error('Choose a document first.');
    return uploadDocument(token, pendingUpload.current.file, expenseId, pendingUpload.current.key);
  }, onSuccess: async doc => {
    pendingUpload.current = null;
    setDuplicateId(doc.duplicate_expense_id ?? null);
    if (!expenseId) onDocumentsChange?.([...new Set([...documentIds, doc.id])]);
    await client.invalidateQueries({ queryKey });
  } });
  const remove = useMutation({ mutationFn: (id: number) => deleteDocument(token, id), onSuccess: async (_, id) => {
    setRemoveId(null); onDocumentsChange?.(documentIds.filter(value => value !== id));
    if (scanQuery.data?.expense_document_id === id) { setScanId(null); setReviewOpen(false); }
    await client.invalidateQueries({ queryKey });
  } });
  const [picking, setPicking] = useState(false);
  const busy = picking || upload.isPending || remove.isPending;
  const canAdd = canManage && !busy && documents.length < 5;
  useEffect(() => { onBusyChange?.(busy); return () => onBusyChange?.(false); }, [busy, onBusyChange]);
  const start = useMutation({ mutationFn: () => {
    if (!readingDoc) throw new Error('Choose a document first.');
    const a = Number(first), b = Number(last);
    if (!Number.isInteger(a) || !Number.isInteger(b) || a < 1 || b < a || b - a >= 3) throw new Error('Select one to three pages.');
    return startDocumentScan(token, readingDoc.id, a, b);
  }, onSuccess: async scan => {
    setScanId(scan.id);
    if (Platform.OS === 'ios') { reviewAfterScanDismiss.current = true; setScanSheetVisible(false); }
    else { setReadingDoc(null); setReviewOpen(true); }
    await client.invalidateQueries({ queryKey });
    await client.invalidateQueries({ queryKey: ['document-scan', scan.id] });
  } });
  const scanQuery = useQuery({ queryKey: ['document-scan', scanId], queryFn: () => fetchDocumentScan(token, scanId!), enabled: scanId !== null,
    refetchInterval: query => ['queued', 'processing'].includes(query.state.data?.status ?? '') ? 2000 : false });
  const scan = scanQuery.data;
  const scanDoc = documents.find(doc => doc.id === scan?.expense_document_id);
  async function pick(source: 'camera' | 'photos' | 'files') {
    setError(null); upload.reset(); setPicking(true);
    try {
      let file: DocumentUpload;
      if (source === 'files') {
        const result = await DocumentPicker.getDocumentAsync({ type: ['application/pdf', 'image/jpeg', 'image/png', 'image/heic', 'image/heif'], copyToCacheDirectory: true, multiple: false });
        if (result.canceled) return;
        file = result.assets[0];
      } else {
        if (source === 'camera' && !(await ImagePicker.requestCameraPermissionsAsync()).granted) throw new Error('Allow camera access in device settings, or choose a file.');
        const result = source === 'camera' ? await ImagePicker.launchCameraAsync({ mediaTypes: ['images'], quality: 0.85 }) : await ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images'], quality: 0.85 });
        if (result.canceled) return;
        file = result.assets[0];
      }
      if ((file.size ?? file.fileSize ?? 0) > 10 * 1024 * 1024) throw new Error('Choose a document of 10 MB or smaller.');
      pendingUpload.current = { file, key: Crypto.randomUUID() }; upload.mutate();
    } catch (e) { setError(errorMessage(e)); }
    finally { setPicking(false); }
  }
  function prepareScan(doc: ExpenseDocument) {
    start.reset(); setReadingDoc(doc); setScanSheetVisible(true); setFirst('1'); setLast('1');
  }
  function reviewScan(id: number) {
    if (onReviewScan) onReviewScan(id);
    else { setScanId(id); setReviewOpen(true); }
  }
  const menuScan = menuDoc?.scan?.id === scan?.id ? scan : menuDoc?.scan;
  const menuScanning = !!menuScan && ['queued', 'processing'].includes(menuScan.status);
  return <View style={styles.section}>
    {documents.length > 0 || expenseId || !canManage ? <View style={styles.headingRow}>
      <ThemedText accessibilityRole="header" style={styles.heading}>Receipts{documents.length ? ` · ${documents.length}` : ''}</ThemedText>
      {canManage && documents.length > 0 ? <HeaderAction accessibilityLabel="Add receipt" accessibilityState={{ disabled: !canAdd }} disabled={!canAdd} onPress={() => setSourceMenuOpen(true)} style={[styles.addAction, !canAdd && styles.dimmed]}>
        <SymbolView name={{ ios: 'plus', android: 'add', web: 'add' }} size={18} tintColor={theme.interactive} />
        <ThemedText themeColor="interactive" style={styles.actionLabel}>Add</ThemedText>
      </HeaderAction> : null}
    </View> : null}
    {canManage && documents.length === 0 ? <AnimatedPressable accessibilityLabel="Add receipt" accessibilityHint="Take a photo or choose a photo or PDF" accessibilityState={{ disabled: !canAdd, busy }} disabled={!canAdd} onPress={() => setSourceMenuOpen(true)} style={[styles.addReceipt, { backgroundColor: theme.surfaceSubtle }, !canAdd && styles.dimmed]}>
      <SymbolView name={{ ios: 'camera', android: 'photo_camera', web: 'photo_camera' }} size={24} tintColor={theme.interactive} />
      <View style={styles.rowCopy}><ThemedText style={styles.actionLabel}>Add receipt</ThemedText><ThemedText type="small" themeColor="textSecondary">Photo or PDF · Optional</ThemedText></View>
      <SymbolView name={{ ios: 'plus', android: 'add', web: 'add' }} size={20} tintColor={theme.interactive} />
    </AnimatedPressable> : null}
    {query.error ? <QueryErrorCard title="Receipts couldn’t load" error={query.error} retrying={query.isFetching} onRetry={() => void query.refetch()} /> : null}
    {query.isPending ? <ThemedText type="small" themeColor="textSecondary">Loading receipts…</ThemedText> : null}
    {duplicateId ? <View style={styles.message}><ThemedText themeColor="warning">This receipt is attached to another expense.</ThemedText><HeaderAction onPress={() => router.push({ pathname: '/(app)/expenses/[id]', params: { id: duplicateId } })}><ThemedText themeColor="interactive">Check possible duplicate</ThemedText></HeaderAction></View> : null}
    {upload.isPending ? <View accessibilityLiveRegion="polite" style={styles.progress}><ActivityIndicator color={theme.interactive} /><ThemedText themeColor="textSecondary">Attaching receipt…</ThemedText></View> : null}
    {upload.error ? <View style={styles.message}><ThemedText themeColor="danger">{errorMessage(upload.error)}</ThemedText><HeaderAction onPress={() => upload.mutate()}><ThemedText themeColor="interactive">Retry upload</ThemedText></HeaderAction></View> : null}
    {!canManage && documents.length === 0 && !query.isPending && !query.error ? <ThemedText themeColor="textSecondary">No receipts attached</ThemedText> : null}
    {documents.map(doc => {
      const latestScan = doc.scan?.id === scan?.id ? scan : doc.scan;
      const reviewable = latestScan?.status === 'ready';
      const scanning = !!latestScan && ['queued', 'processing'].includes(latestScan.status);
      const needsRetry = latestScan && ['waiting', 'failed'].includes(latestScan.status);
      const status = scanning ? 'Scanning…' : reviewable ? 'Ready to review' : latestScan?.status === 'applied' ? 'Details used' : needsRetry ? 'Scan needs attention' : null;
      return <View key={doc.id} style={[styles.document, { borderBottomColor: theme.border }]}>
        <View style={styles.documentRow}>
          <AnimatedPressable accessibilityLabel={`Open ${doc.filename}`} onPress={() => { void openDocument(token, doc).catch(e => setError(errorMessage(e))); }} style={styles.openDocument}>
            <SymbolView name={{ ios: 'doc.text', android: 'description', web: 'description' }} size={24} tintColor={theme.textSecondary} />
            <View style={styles.rowCopy}>
              <ThemedText style={styles.filename}>{doc.filename}</ThemedText>
              <ThemedText type="small" themeColor="textSecondary">{doc.mime_type === 'application/pdf' ? 'PDF' : 'Photo'}{doc.page_count ? ` · ${doc.page_count} ${doc.page_count === 1 ? 'page' : 'pages'}` : ''}</ThemedText>
              {status ? <ThemedText accessibilityLiveRegion="polite" type="small" themeColor={needsRetry ? 'warning' : reviewable || latestScan?.status === 'applied' ? 'positive' : 'textSecondary'}>{status}</ThemedText> : null}
            </View>
          </AnimatedPressable>
          {canManage ? <HeaderAction accessibilityLabel={`Receipt options for ${doc.filename}`} disabled={busy} onPress={() => setMenuDoc(doc)} style={styles.moreAction}>
            <SymbolView name={{ ios: 'ellipsis', android: 'more_horiz', web: 'more_horiz' }} size={24} tintColor={theme.interactive} />
          </HeaderAction> : null}
        </View>
        {canManage && (reviewable || (!latestScan && query.data?.meta?.can_scan) || needsRetry) ? <HeaderAction accessibilityLabel={reviewable ? 'Review receipt' : needsRetry ? 'View scan status' : 'Scan receipt'} disabled={start.isPending} onPress={() => {
          if (reviewable) reviewScan(latestScan.id);
          else if (needsRetry) { setScanId(latestScan.id); setReviewOpen(true); }
          else prepareScan(doc);
        }} style={[styles.scanAction, { backgroundColor: theme.surfaceSubtle }]}>
          <SymbolView name={{ ios: 'viewfinder', android: 'document_scanner', web: 'document_scanner' }} size={20} tintColor={theme.interactive} />
          <ThemedText themeColor="interactive" style={styles.actionLabel}>{reviewable ? 'Review receipt' : needsRetry ? 'View scan status' : 'Scan receipt'}</ThemedText>
        </HeaderAction> : null}
        {removeId === doc.id ? <View style={[styles.removal, { backgroundColor: theme.dangerSurface }]}>
          <ThemedText>Remove receipt? Your expense stays the same.</ThemedText>
          <View style={styles.confirmActions}>
            <HeaderAction disabled={remove.isPending} onPress={() => setRemoveId(null)}><ThemedText themeColor="interactive">Keep receipt</ThemedText></HeaderAction>
            <HeaderAction disabled={remove.isPending} onPress={() => remove.mutate(doc.id)}><ThemedText themeColor="danger">{remove.isPending ? 'Removing…' : 'Remove receipt'}</ThemedText></HeaderAction>
          </View>
        </View> : null}
      </View>;
    })}
    {documents.length >= 5 && canManage ? <ThemedText type="small" themeColor="textSecondary">5 receipts attached. Remove one to add another.</ThemedText> : null}
    {canManage && documents.length > 0 && query.data && !query.data.meta?.can_scan ? <ThemedText type="small" themeColor="textSecondary">Scanning is unavailable. You can still attach receipts.</ThemedText> : null}
    {scan && ['waiting', 'failed'].includes(scan.status) ? <ThemedText themeColor="warning">{scan.error_message ?? 'Couldn’t scan this receipt. Try scanning again from its options.'}{scan.retry_at ? ` Try again after ${new Date(scan.retry_at).toLocaleString()}.` : ''}</ThemedText> : null}
    {scanQuery.error || remove.error || error ? <ThemedText accessibilityLiveRegion="polite" themeColor="danger">{error ?? errorMessage(scanQuery.error ?? remove.error)}</ThemedText> : null}
    <ActionSheet title="Add receipt" description="Up to 5 receipts · 10 MB each" visible={sourceMenuOpen} onClose={() => setSourceMenuOpen(false)} onDismiss={menuDismissed} actions={[
      { label: 'Take photo', onPress: () => menuAction(() => void pick('camera')) },
      { label: 'Choose photo', onPress: () => menuAction(() => void pick('photos')) },
      { label: 'Choose file', onPress: () => menuAction(() => void pick('files')) },
    ]} />
    <ActionSheet title="Receipt options" description={menuDoc?.expires_at ? 'Draft uploads are kept for 48 hours.' : undefined} visible={!!menuDoc} onClose={() => setMenuDoc(null)} onDismiss={menuDismissed} actions={menuDoc ? [
      { label: 'Open receipt', onPress: () => menuAction(() => { void openDocument(token, menuDoc).catch(e => setError(errorMessage(e))); }) },
      ...(query.data?.meta?.can_scan && !start.isPending && !menuScanning ? [{ label: menuScan ? 'Scan again' : 'Scan receipt', onPress: () => menuAction(() => prepareScan(menuDoc)) }] : []),
      { label: 'Remove receipt', destructive: true, onPress: () => menuAction(() => { remove.reset(); setRemoveId(menuDoc.id); }) },
    ] : []} />
    {readingDoc ? <ExpenseEditorSheet title="Scan receipt" visible={scanSheetVisible} onClose={() => {
      if (start.isPending) return;
      setScanSheetVisible(false);
      if (Platform.OS !== 'ios') setReadingDoc(null);
    }} onDismiss={() => {
      setReadingDoc(null);
      if (reviewAfterScanDismiss.current) { reviewAfterScanDismiss.current = false; setReviewOpen(true); }
    }} footer={<PrimaryButton label="Start scan" loadingLabel="Starting scan…" loading={start.isPending} onPress={() => start.mutate()} />}>
      <ThemedText style={styles.filename}>{readingDoc.filename}</ThemedText>
      <ThemedText>Fill in the amount, date and items. You’ll review the results first.</ThemedText>
      <ThemedText type="small" themeColor="textSecondary">OCR.space reads the image; Groq processes the text. Your receipt is shared with these services only when you scan.</ThemedText>
      {readingDoc.mime_type === 'application/pdf' ? <><FormField label="First page" value={first} onChangeText={setFirst} keyboardType="number-pad" /><FormField label="Last page" value={last} onChangeText={setLast} keyboardType="number-pad" /><ThemedText type="small" themeColor="textSecondary">Up to 3 pages per scan. The full PDF stays attached.</ThemedText></> : null}
      {start.error ? <ThemedText themeColor="danger">{errorMessage(start.error)}</ThemedText> : null}
    </ExpenseEditorSheet> : null}
    {reviewOpen && scan?.status === 'ready' && scan.result && scanDoc && onApply ? <DocumentReview key={scan.id} doc={scanDoc} scan={{ ...scan, result: scan.result }} token={token} defaultCurrency={currency} onApply={onApply} onClose={() => setReviewOpen(false)} /> : null}
  </View>;
}

const styles = StyleSheet.create({
  section: { gap: Spacing.two },
  headingRow: { flexDirection: 'row', alignItems: 'center', gap: Spacing.two },
  heading: { flex: 1, fontWeight: '600' },
  addAction: { flexDirection: 'row', alignItems: 'center', gap: Spacing.one },
  actionLabel: { fontWeight: '600', flexShrink: 1 },
  addReceipt: { minHeight: 72, flexDirection: 'row', alignItems: 'center', gap: Spacing.three, padding: Spacing.three, borderRadius: Radius.control },
  rowCopy: { flex: 1, minWidth: 0, gap: Spacing.half },
  message: { gap: Spacing.one },
  progress: { flexDirection: 'row', alignItems: 'center', gap: Spacing.two, paddingVertical: Spacing.two },
  document: { gap: Spacing.two, paddingBottom: Spacing.two, borderBottomWidth: StyleSheet.hairlineWidth },
  documentRow: { flexDirection: 'row', alignItems: 'center', gap: Spacing.one },
  openDocument: { flex: 1, minWidth: 0, minHeight: 64, flexDirection: 'row', alignItems: 'center', gap: Spacing.two, paddingVertical: Spacing.two },
  filename: { fontWeight: '600', flexShrink: 1 },
  moreAction: { alignItems: 'center', alignSelf: 'flex-start' },
  scanAction: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: Spacing.two, paddingHorizontal: Spacing.three, borderRadius: Radius.control },
  removal: { padding: Spacing.three, borderRadius: Radius.control, gap: Spacing.two },
  confirmActions: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.three },
  dimmed: { opacity: 0.65 },
});
