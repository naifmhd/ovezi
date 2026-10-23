import { apiMultipartRequest, apiRequest, apiTextRequest } from '@/lib/api-client';
import type { Group, GroupBalances, GroupMember, GroupSpending, PaginatedResponse } from '@/types/api';

type DataResponse<T> = { data: T };

export async function fetchGroupSpending(token: string, groupId: number) {
  const response = await apiRequest<DataResponse<GroupSpending>>(`/groups/${groupId}/spending`, { token });
  return response.data;
}

export function fetchGroups(token: string, status: 'active' | 'archived' = 'active') {
  return apiRequest<PaginatedResponse<Group>>(`/groups?status=${status}&per_page=100`, { token });
}

export function fetchGroupsPage(token: string, status: 'active' | 'archived' | 'hidden' | 'deleted', search: string, page: number, signal?: AbortSignal) {
  const params = new URLSearchParams({ status, per_page: '30', page: String(page) });
  if (search) params.set('q', search);
  return apiRequest<PaginatedResponse<Group>>(`/groups?${params}`, { token, signal });
}

export async function fetchGroup(token: string, groupId: number) {
  const response = await apiRequest<DataResponse<Group>>(`/groups/${groupId}`, { token });
  return response.data;
}

export async function createGroup(
  token: string,
  input: { name: string; reportingCurrencyCode: string },
) {
  const response = await apiRequest<DataResponse<Group>>('/groups', {
    method: 'POST',
    token,
    body: {
      name: input.name,
      reporting_currency_code: input.reportingCurrencyCode,
    },
  });
  return response.data;
}

export async function fetchGroupBalances(token: string, groupId: number) {
  const response = await apiRequest<DataResponse<GroupBalances>>(`/groups/${groupId}/balances`, {
    token,
  });
  return response.data;
}

export async function updateGroup(
  token: string,
  groupId: number,
  input: { name: string; reportingCurrencyCode: string },
) {
  const response = await apiRequest<DataResponse<Group>>(`/groups/${groupId}`, {
    method: 'PATCH',
    token,
    body: {
      name: input.name,
      reporting_currency_code: input.reportingCurrencyCode,
    },
  });
  return response.data;
}

export type GroupPhotoUpload = {
  uri: string;
  fileName?: string | null;
  mimeType?: string | null;
  file?: File;
};

export async function uploadGroupPhoto(
  token: string,
  groupId: number,
  photo: GroupPhotoUpload,
) {
  const body = new FormData();

  if (photo.file) {
    body.append('photo', photo.file, photo.fileName ?? photo.file.name);
  } else {
    body.append('photo', {
      uri: photo.uri,
      name: photo.fileName ?? groupPhotoName(photo),
      type: photo.mimeType ?? 'image/jpeg',
    } as unknown as Blob);
  }

  const response = await apiMultipartRequest<DataResponse<Group>>(
    `/groups/${groupId}/photo`,
    token,
    body,
  );
  return response.data;
}

export function deleteGroupPhoto(token: string, groupId: number) {
  return apiRequest<void>(`/groups/${groupId}/photo`, {
    method: 'DELETE',
    token,
  });
}

export async function setGroupArchived(token: string, groupId: number, archived: boolean) {
  const response = await apiRequest<DataResponse<Group>>(`/groups/${groupId}/archive`, {
    method: archived ? 'PUT' : 'DELETE',
    token,
  });
  return response.data;
}

export async function addGroupPlaceholder(token: string, groupId: number, placeholderId: number) {
  const response = await apiRequest<DataResponse<GroupMember>>(`/groups/${groupId}/members`, {
    method: 'POST',
    token,
    body: { placeholder_id: placeholderId },
  });
  return response.data;
}

export async function removeGroupMember(token: string, groupId: number, memberId: number) {
  const response = await apiRequest<DataResponse<GroupMember>>(
    `/groups/${groupId}/members/${memberId}`,
    { method: 'DELETE', token },
  );
  return response.data;
}

export async function transferGroupOwnership(token: string, groupId: number, userId: number) {
  const response = await apiRequest<DataResponse<Group>>(`/groups/${groupId}/owner`, {
    method: 'PUT',
    token,
    body: { user_id: userId },
  });
  return response.data;
}

export function fetchGroupHistoryCsv(token: string, groupId: number) {
  return apiTextRequest(`/groups/${groupId}/export`, token, 'text/csv');
}

function groupPhotoName(photo: GroupPhotoUpload) {
  const uriName = photo.uri.split('/').pop()?.split('?')[0];
  if (uriName?.includes('.')) return uriName;

  const extension = photo.mimeType?.split('/')[1]?.replace('jpeg', 'jpg') ?? 'jpg';
  return `group-photo.${extension}`;
}

export function deleteGroup(token: string, id: number) { return apiRequest(`/groups/${id}`, { method: 'DELETE', token }); }
export function restoreGroup(token: string, id: number) { return apiRequest(`/groups/${id}/restore`, { method: 'POST', token }); }
export function hideGroup(token: string, id: number, hidden: boolean) { return apiRequest(`/groups/${id}/hidden`, { method: 'PUT', token, body: { hidden } }); }
