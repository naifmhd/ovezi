import { financialRequest } from '@/lib/financial-request';
import { apiMultipartRequest, apiRequest } from '@/lib/api-client';
import type { Expense, ExpenseType, PaginatedResponse, SplitType } from '@/types/api';

type DataResponse<T> = { data: T };

export type ExpenseParticipantInput = {
  user_id?: number;
  placeholder_id?: number;
  value?: number;
  included_in_split?: boolean;
  amount_paid_minor?: number;
};

export type CreateExpenseInput = {
  document_ids?: number[];
  applied_scan_id?: number;
  payment_confirmed?: boolean;
  expected_version?: number;
  item_split?: import('@/lib/expense-documents-api').ItemSplit | null;
  expense_type: 'group' | 'direct' | 'personal';
  group_id?: number;
  payer_user_id?: number;
  payer_placeholder_id?: number;
  amount_minor: number;
  currency_code: string;
  description: string;
  category?: string;
  occurred_at: string;
  split_type?: SplitType;
  participants?: ExpenseParticipantInput[];
  expense_rate?: string;
  confirmed_duplicate?: boolean;
};

export type UpdateExpenseInput = CreateExpenseInput & {
  recalculate_rate?: boolean;
};

export function fetchExpenses(
  token: string,
  options: { friendId?: number; groupId?: number; expenseType?: ExpenseType; perPage?: number; page?: number; search?: string; from?: string; before?: string } = {},
) {
  const params = new URLSearchParams();
  if (options.friendId) params.set('friend_id', String(options.friendId));
  if (options.groupId) params.set('group_id', String(options.groupId));
  if (options.expenseType) params.set('expense_type', options.expenseType);
  if (options.search) params.set('q', options.search);
  if (options.from) params.set('from', options.from);
  if (options.before) params.set('before', options.before);
  if (options.page) params.set('page', String(options.page));
  params.set('per_page', String(options.perPage ?? 20));

  return apiRequest<PaginatedResponse<Expense>>(`/expenses?${params.toString()}`, { token });
}

export async function createExpense(token: string, input: CreateExpenseInput) {
  const response = await financialRequest<DataResponse<Expense>>('/expenses', token, input);
  return response.data;
}

export async function updateExpense(token: string, expenseId: number, input: UpdateExpenseInput) {
  const response = await apiRequest<DataResponse<Expense>>(`/expenses/${expenseId}`, {
    method: 'PUT',
    token,
    body: input,
  });
  return response.data;
}

export async function fetchExpense(token: string, expenseId: number) {
  const response = await apiRequest<DataResponse<Expense>>(`/expenses/${expenseId}`, { token });
  return response.data;
}

export function deleteExpense(token: string, expenseId: number) {
  return apiRequest<void>(`/expenses/${expenseId}`, {
    method: 'DELETE',
    token,
  });
}

export async function restoreExpense(token: string, expenseId: number) {
  const response = await apiRequest<DataResponse<Expense>>(`/expenses/${expenseId}/restore`, {
    method: 'POST',
    token,
  });
  return response.data;
}

export function deleteExpenseReceipt(token: string, expenseId: number) {
  return apiRequest<void>(`/expenses/${expenseId}/receipt`, {
    method: 'DELETE',
    token,
  });
}

export type ReceiptUpload = {
  uri: string;
  fileName?: string | null;
  mimeType?: string | null;
  file?: File;
};

export async function uploadExpenseReceipt(
  token: string,
  expenseId: number,
  receipt: ReceiptUpload,
) {
  const body = new FormData();

  if (receipt.file) {
    body.append('receipt', receipt.file, receipt.fileName ?? receipt.file.name);
  } else {
    body.append('receipt', {
      uri: receipt.uri,
      name: receipt.fileName ?? receiptName(receipt),
      type: receipt.mimeType ?? 'image/jpeg',
    } as unknown as Blob);
  }

  const response = await apiMultipartRequest<DataResponse<Expense>>(
    `/expenses/${expenseId}/receipt`,
    token,
    body,
  );

  return response.data;
}

function receiptName(receipt: ReceiptUpload) {
  const uriName = receipt.uri.split('/').pop()?.split('?')[0];
  if (uriName?.includes('.')) return uriName;

  const extension = receipt.mimeType?.split('/')[1]?.replace('jpeg', 'jpg') ?? 'jpg';
  return `receipt.${extension}`;
}
