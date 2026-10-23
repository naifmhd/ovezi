import { router } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import * as DocumentPicker from 'expo-document-picker';
import * as ImagePicker from 'expo-image-picker';
import * as Crypto from 'expo-crypto';
import { View } from 'react-native';
import { ThemedText } from '@/components/themed-text';
import { FormField } from '@/components/auth/form-field';
import { PrimaryButton } from '@/components/auth/primary-button';
import { ExpenseEditorSheet } from '@/components/expense-editor-controls';
import { HeaderAction } from '@/components/ui/header-action';
import { Disclosure } from '@/components/ui/disclosure';
import { QueryErrorCard } from '@/components/query-error-card';
import { DocumentReview } from '@/components/document-review';
import { errorMessage } from '@/lib/api-client';
import { deleteDocument, fetchDocuments, fetchDocumentScan, openDocument, startDocumentScan, uploadDocument, type DocumentUpload, type ExpenseDocument, type ReviewedScan } from '@/lib/expense-documents-api';
import { useAuthStore } from '@/stores/auth-store';

export function ExpenseDocuments({ expenseId, documentIds = [], onDocumentsChange, onBusyChange, onApply, onReviewScan, canManage = true, initialScanId, initiallyOpen = false }: {
  expenseId?: number; documentIds?: number[]; onDocumentsChange?: (ids: number[]) => void;
  onBusyChange?: (busy: boolean) => void;
  onApply?: (review: ReviewedScan) => void; onReviewScan?: (scanId: number) => void;
  canManage?: boolean; initialScanId?: number; initiallyOpen?: boolean;
}) {
  const token = useAuthStore(s => s.token)!;
  const currency = useAuthStore(s => s.user?.default_currency_code) ?? 'MVR';
  const client = useQueryClient();
  const queryKey = ['expense-documents', expenseId ?? 'draft'];
  const query = useQuery({ queryKey, queryFn: () => fetchDocuments(token, expenseId) });
  const documents = (query.data?.data ?? []).filter(doc => expenseId || documentIds.includes(doc.id));
  const [error, setError] = useState<string | null>(null);
  const [duplicateId, setDuplicateId] = useState<number | null>(null);
  const [removeId, setRemoveId] = useState<number | null>(null);
  const [readingDoc, setReadingDoc] = useState<ExpenseDocument | null>(null);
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
  const busy = upload.isPending || remove.isPending;
  useEffect(() => { onBusyChange?.(busy); return () => onBusyChange?.(false); }, [busy, onBusyChange]);
  const start = useMutation({ mutationFn: () => {
    if (!readingDoc) throw new Error('Choose a document first.');
    const a = Number(first), b = Number(last);
    if (!Number.isInteger(a) || !Number.isInteger(b) || a < 1 || b < a || b - a >= 3) throw new Error('Select one to three pages.');
    return startDocumentScan(token, readingDoc.id, a, b);
  }, onSuccess: async scan => {
    setScanId(scan.id); setReadingDoc(null); setReviewOpen(true);
    await client.invalidateQueries({ queryKey });
    await client.invalidateQueries({ queryKey: ['document-scan', scan.id] });
  } });
  const scanQuery = useQuery({ queryKey: ['document-scan', scanId], queryFn: () => fetchDocumentScan(token, scanId!), enabled: scanId !== null,
    refetchInterval: query => ['queued', 'processing'].includes(query.state.data?.status ?? '') ? 2000 : false });
  const scan = scanQuery.data;
  const scanDoc = documents.find(doc => doc.id === scan?.expense_document_id);
  async function pick(source: 'camera' | 'photos' | 'files') {
    setError(null); upload.reset();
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
  }
  return <Disclosure title={expenseId ? 'Receipts and invoices' : 'Scan or attach a receipt'} initiallyOpen={initiallyOpen || !!initialScanId || documents.length > 0}>
    <ThemedText themeColor="textSecondary">{expenseId ? 'Add evidence to this expense. Attaching a document does not change its amount or split.' : 'Attach a photo or PDF, then optionally read it to fill in this expense.'}</ThemedText>
    {canManage ? <ThemedText themeColor="textSecondary">Up to 5 documents · 10 MB each · 3 pages per scan</ThemedText> : null}
    {query.error ? <QueryErrorCard title="Documents couldn’t load" error={query.error} retrying={query.isFetching} onRetry={() => void query.refetch()} /> : null}
    {query.isPending ? <ThemedText themeColor="textSecondary">Loading documents…</ThemedText> : null}
    {canManage ? <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 16 }}>
      <HeaderAction disabled={upload.isPending || documents.length >= 5} onPress={() => void pick('camera')}><ThemedText themeColor="interactive">Take photo</ThemedText></HeaderAction>
      <HeaderAction disabled={upload.isPending || documents.length >= 5} onPress={() => void pick('photos')}><ThemedText themeColor="interactive">Choose photo</ThemedText></HeaderAction>
      <HeaderAction disabled={upload.isPending || documents.length >= 5} onPress={() => void pick('files')}><ThemedText themeColor="interactive">Choose file or PDF</ThemedText></HeaderAction>
    </View> : null}
    {duplicateId ? <View style={{ gap: 6 }}><ThemedText themeColor="warning">This document is already attached to another expense. Check it before recording the payment again.</ThemedText><HeaderAction onPress={() => router.push({ pathname: '/(app)/expenses/[id]', params: { id: duplicateId } })}><ThemedText themeColor="interactive">View possible duplicate expense</ThemedText></HeaderAction></View> : null}
    {upload.isPending ? <ThemedText accessibilityLiveRegion="polite">Uploading document…</ThemedText> : null}
    {upload.error ? <><ThemedText themeColor="danger">{errorMessage(upload.error)} Your expense details are still here.</ThemedText><HeaderAction onPress={() => upload.mutate()}><ThemedText themeColor="interactive">Retry document upload</ThemedText></HeaderAction></> : null}
    {documents.length === 0 && !query.isPending ? <ThemedText themeColor="textSecondary">No documents attached. You can save manually and add them later.</ThemedText> : null}
    {documents.map(doc => {
      const latestScan = doc.scan?.id === scan?.id ? scan : doc.scan;
      const reviewable = latestScan?.status === 'ready';
      const scanning = latestScan && ['queued', 'processing'].includes(latestScan.status);
      return <View key={doc.id} style={{ gap: 6, paddingVertical: 12 }}>
      <ThemedText style={{ fontWeight: '600' }}>{doc.filename}</ThemedText>
      <ThemedText themeColor="textSecondary">{doc.mime_type === 'application/pdf' ? 'PDF' : 'Photo'}{doc.page_count ? ` · ${doc.page_count} ${doc.page_count === 1 ? 'page' : 'pages'}` : ''}{doc.expires_at ? ' · Draft upload expires after 48 hours' : ''}</ThemedText>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 16 }}>
        <HeaderAction onPress={() => { void openDocument(token, doc).catch(e => setError(errorMessage(e))); }}><ThemedText themeColor="interactive">Open {doc.filename}</ThemedText></HeaderAction>
        {canManage ? <>
          {reviewable ? <HeaderAction onPress={() => { if (onReviewScan) onReviewScan(latestScan.id); else { setScanId(latestScan.id); setReviewOpen(true); } }}><ThemedText themeColor="interactive">Review receipt</ThemedText></HeaderAction> : null}
          <HeaderAction disabled={!query.data?.meta?.can_scan || start.isPending || !!scanning} onPress={() => { start.reset(); setReadingDoc(doc); setFirst('1'); setLast('1'); }}><ThemedText themeColor="interactive">{scanning ? 'Reading document…' : latestScan ? 'Read again' : 'Read document'}</ThemedText></HeaderAction>
          {latestScan && ['waiting', 'failed'].includes(latestScan.status) ? <HeaderAction onPress={() => { setScanId(latestScan.id); setReviewOpen(true); }}><ThemedText themeColor="interactive">View scan status</ThemedText></HeaderAction> : null}
          <HeaderAction onPress={() => setRemoveId(doc.id)}><ThemedText themeColor="danger">Remove document</ThemedText></HeaderAction>
        </> : null}
      </View>
      {latestScan?.status === 'applied' ? <ThemedText themeColor="textSecondary">Receipt details already used. Edit the expense to change its items or split.</ThemedText> : null}
      {removeId === doc.id ? <View style={{ gap: 8 }}><ThemedText>Remove this attachment? The expense and split will stay the same.</ThemedText><HeaderAction disabled={remove.isPending} onPress={() => remove.mutate(doc.id)}><ThemedText themeColor="danger">Confirm removal</ThemedText></HeaderAction><HeaderAction onPress={() => setRemoveId(null)}><ThemedText themeColor="interactive">Keep document</ThemedText></HeaderAction></View> : null}
    </View>;
    })}
    {canManage && query.data && !query.data.meta?.can_scan ? <ThemedText themeColor="textSecondary">Document reading is not configured yet. Attachments and manual entry are available.</ThemedText> : null}
    {scan && ['queued', 'processing'].includes(scan.status) ? <ThemedText accessibilityLiveRegion="polite">{scan.status === 'queued' ? 'Waiting to read your document…' : 'Reading document…'} You can leave and return to this draft.</ThemedText> : null}
    {scan && ['waiting', 'failed'].includes(scan.status) ? <ThemedText themeColor="warning">{scan.error_message}{scan.retry_at ? ` Retry after ${new Date(scan.retry_at).toLocaleString()}.` : ''}</ThemedText> : null}
    {scanQuery.error || remove.error || error ? <ThemedText themeColor="danger">{error ?? errorMessage(scanQuery.error ?? remove.error)}</ThemedText> : null}
    {readingDoc ? <ExpenseEditorSheet title="Read document" visible onClose={() => setReadingDoc(null)} footer={<PrimaryButton label="Read document and continue" loadingLabel="Starting scan…" loading={start.isPending} onPress={() => start.mutate()} />}>
      <ThemedText>{readingDoc.filename}</ThemedText>
      <ThemedText themeColor="textSecondary">OCR.space will read the selected document pages. Groq will process the extracted text. Review the results before saving any changes. Attaching alone does not send it to either provider.</ThemedText>
      {readingDoc.mime_type === 'application/pdf' ? <><FormField label="First page to read" value={first} onChangeText={setFirst} keyboardType="number-pad" /><FormField label="Last page to read" value={last} onChangeText={setLast} keyboardType="number-pad" /><ThemedText themeColor="textSecondary">Select up to three pages. The original file stays attached.</ThemedText></> : null}
      {start.error ? <ThemedText themeColor="danger">{errorMessage(start.error)}</ThemedText> : null}
    </ExpenseEditorSheet> : null}
    {reviewOpen && scan?.status === 'ready' && scan.result && scanDoc && onApply ? <DocumentReview key={scan.id} doc={scanDoc} scan={{ ...scan, result: scan.result }} token={token} defaultCurrency={currency} onApply={onApply} onClose={() => setReviewOpen(false)} /> : null}
  </Disclosure>;
}
