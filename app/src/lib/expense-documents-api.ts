import * as Crypto from 'expo-crypto';
import * as FileSystem from 'expo-file-system/legacy';
import * as Sharing from 'expo-sharing';
import { Platform } from 'react-native';
import { apiBaseUrl, apiMultipartRequest, apiRequest } from '@/lib/api-client';

export type ItemSplit = {
  currency_code: string;
  items: { label: string; quantity?: string | null; amount_minor: number; weights: { key: string; weight: number }[] }[];
  adjustments: { label: string; amount_minor: number }[];
  adjustment_split: 'proportional' | 'equal';
};
export type ScanResult = {
  document_type: 'receipt' | 'bill' | 'invoice' | 'credit_note' | 'unknown';
  category?: string | null; merchant: string | null; date: string | null; currency: string | null; total: string | null;
  amount_paid: string | null; amount_due: string | null; invoice_number: string | null; due_date: string | null;
  items: { label: string; quantity: string | null; amount: string | null; page: number; evidence: string }[];
  adjustments: { label: string; amount: string | null }[]; warnings: string[];
};
export type DocumentScan = { id: number; expense_document_id: number; status: 'queued' | 'processing' | 'ready' | 'waiting' | 'failed' | 'applied'; result: ScanResult | null; error_message: string | null; retry_at: string | null; first_page: number; last_page: number };
export type ExpenseDocument = { id: number; expense_id: number | null; duplicate_expense_id?: number | null; filename: string; mime_type: string; bytes: number; page_count: number | null; url: string; created_at: string; expires_at: string | null; scan?: Pick<DocumentScan, 'id' | 'status' | 'error_message' | 'retry_at'> | null };
export type DocumentUpload = { uri: string; name?: string | null; fileName?: string | null; mimeType?: string | null; file?: File; size?: number; fileSize?: number };
export type ReviewedScan = { documentId: number; scanId: number; category?: string | null; description: string; date: string; currency: string; amount: string; itemSplit: ItemSplit | null; paymentConfirmed: boolean };

export function fetchDocuments(token: string, expenseId?: number) {
  return apiRequest<{ data: ExpenseDocument[]; meta: { can_scan: boolean } }>(`/documents${expenseId ? `?expense_id=${expenseId}` : ''}`, { token });
}
export async function uploadDocument(token: string, file: DocumentUpload, expenseId?: number, uploadKey = Crypto.randomUUID()) {
  const body = new FormData();
  if (file.file) body.append('document', file.file, file.name ?? file.fileName ?? file.file.name);
  else body.append('document', { uri: file.uri, name: file.name ?? file.fileName ?? 'receipt.jpg', type: file.mimeType ?? 'image/jpeg' } as unknown as Blob);
  body.append('upload_key', uploadKey);
  if (expenseId) body.append('expense_id', String(expenseId));
  return (await apiMultipartRequest<{ data: ExpenseDocument }>('/documents', token, body)).data;
}
export function deleteDocument(token: string, id: number) { return apiRequest<void>(`/documents/${id}`, { token, method: 'DELETE' }); }
export async function startDocumentScan(token: string, id: number, firstPage: number, lastPage: number) {
  return (await apiRequest<{ data: Pick<DocumentScan, 'id' | 'status'> }>(`/documents/${id}/scans`, { token, method: 'POST', body: { consent: true, first_page: firstPage, last_page: lastPage } })).data;
}
export async function fetchDocumentScan(token: string, id: number) { return (await apiRequest<{ data: DocumentScan }>(`/document-scans/${id}`, { token })).data; }
export async function openDocument(token: string, doc: ExpenseDocument) {
  const path = `/documents/${doc.id}/file`;
  if (Platform.OS === 'web') {
    const response = await fetch(apiBaseUrl + path, { headers: { Authorization: `Bearer ${token}` } });
    if (!response.ok) throw new Error('Couldn’t open this document. Try again.');
    const url = URL.createObjectURL(await response.blob());
    const anchor = document.createElement('a'); anchor.href = url; anchor.download = doc.filename; anchor.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    return;
  }
  if (!FileSystem.cacheDirectory || !await Sharing.isAvailableAsync()) throw new Error('Document viewing is unavailable on this device.');
  const extension = ({ 'application/pdf': 'pdf', 'image/png': 'png', 'image/heic': 'heic', 'image/heif': 'heif' } as Record<string, string>)[doc.mime_type] ?? 'jpg';
  const file = `${FileSystem.cacheDirectory}ovezi-document-${doc.id}.${extension}`;
  const response = await FileSystem.downloadAsync(apiBaseUrl + path, file, { headers: { Authorization: `Bearer ${token}` } });
  if (response.status !== 200) { await FileSystem.deleteAsync(file, { idempotent: true }); throw new Error('Couldn’t open this document.'); }
  try { await Sharing.shareAsync(file, { mimeType: doc.mime_type, dialogTitle: 'Open document' }); }
  finally { await FileSystem.deleteAsync(file, { idempotent: true }); }
}
