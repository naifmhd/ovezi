import { Disclosure } from '@/components/ui/disclosure';
import { ExpenseDocuments } from '@/components/expense-documents';
import { BackButton } from '@/components/ui/back-button';
import { expenseNetForUser, expensePayerLabel } from '@/lib/expense-impact';
import { HeaderAction } from '@/components/ui/header-action';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { router, useLocalSearchParams } from 'expo-router';
import { useEffect, useState } from 'react';
import { Pressable, RefreshControl, ScrollView, StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { QueryErrorCard } from '@/components/query-error-card';
import { Spacing } from '@/constants/theme';
import { errorMessage } from '@/lib/api-client';
import {
  deleteExpense,
  fetchExpense,
  restoreExpense,
} from '@/lib/expenses-api';
import { formatMoney } from '@/lib/format';
import { fetchGroup } from '@/lib/groups-api';
import { useAuthStore } from '@/stores/auth-store';
import type { Expense, ExpenseSplit } from '@/types/api';

function firstParam(value: string | string[] | undefined) {
  return Array.isArray(value) ? value[0] : value;
}

export default function ExpenseDetailScreen() {
  const params = useLocalSearchParams<{ id?: string | string[] }>();
  const expenseId = Number(firstParam(params.id));
  const token = useAuthStore((state) => state.token)!;
  const user = useAuthStore((state) => state.user)!;
  const queryClient = useQueryClient();
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [deletedAt, setDeletedAt] = useState<number | null>(null);
  const [undoSeconds, setUndoSeconds] = useState(30);
  const validExpenseId = Number.isInteger(expenseId) && expenseId > 0;
  const expenseQuery = useQuery({
    queryKey: ['expense', expenseId],
    queryFn: () => fetchExpense(token, expenseId),
    enabled: validExpenseId,
  });
  const expense = expenseQuery.data;
  const groupQuery = useQuery({
    queryKey: ['group', expense?.group_id],
    queryFn: () => fetchGroup(token, expense!.group_id!),
    enabled: Boolean(expense?.group_id),
  });
  const error = expenseQuery.error ?? groupQuery.error;
  const isGroupOwner = groupQuery.data?.members?.some(
    (member) => member.user?.id === user.id && member.role === 'owner',
  ) ?? false;
  const canManage = expense?.created_by === user.id || Boolean(expense?.group_id && isGroupOwner);
  const deleteMutation = useMutation({
    mutationFn: () => deleteExpense(token, expenseId),
    onSuccess: async () => {
      setConfirmingDelete(false);
      setDeletedAt(Date.now());
      setUndoSeconds(30);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['expenses'] }),
        queryClient.invalidateQueries({ queryKey: ['group-spending'] }),
        queryClient.invalidateQueries({ queryKey: ['activity'] }),
        queryClient.invalidateQueries({ queryKey: ['group-balances'] }),
        queryClient.invalidateQueries({ queryKey: ['dashboard-balances'] }),
      ]);
    },
  });
  const restoreMutation = useMutation({
    mutationFn: () => restoreExpense(token, expenseId),
    onSuccess: async (restoredExpense) => {
      setDeletedAt(null);
      setUndoSeconds(30);
      queryClient.setQueryData(['expense', expenseId], restoredExpense);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['expenses'] }),
        queryClient.invalidateQueries({ queryKey: ['group-spending'] }),
        queryClient.invalidateQueries({ queryKey: ['activity'] }),
        queryClient.invalidateQueries({ queryKey: ['group-balances'] }),
        queryClient.invalidateQueries({ queryKey: ['dashboard-balances'] }),
      ]);
    },
  });

  useEffect(() => {
    if (deletedAt === null) return;

    const timer = setInterval(() => {
      const seconds = Math.max(0, 30 - Math.floor((Date.now() - deletedAt) / 1000));
      setUndoSeconds(seconds);
      if (seconds === 0) {
        clearInterval(timer);
        router.back();
      }
    }, 250);

    return () => clearInterval(timer);
  }, [deletedAt]);

  const mutationError = deleteMutation.error
    ?? restoreMutation.error
;

  return (
    <ThemedView style={styles.screen}>
      <SafeAreaView edges={['top']} style={styles.safeArea}>
        <View style={styles.header}>
          <BackButton fallback="/(app)" />
          <ThemedText style={styles.headerTitle}>Expense</ThemedText>
          {expense && canManage && deletedAt === null ? (
            <HeaderAction style={{ alignItems: 'flex-end' }}
              onPress={() => router.push({
                pathname: '/(app)/expenses/create',
                params: { expenseId: expense.id },
              })}>
              <ThemedText style={styles.headerAction} themeColor="primary">Edit</ThemedText>
            </HeaderAction>
          ) : <View style={styles.headerSpacer} />}
        </View>
        <ScrollView
          contentContainerStyle={styles.content}
          refreshControl={(
            <RefreshControl
              refreshing={expenseQuery.isRefetching || groupQuery.isRefetching}
              onRefresh={() => {
                void expenseQuery.refetch();
                if (expense?.group_id) void groupQuery.refetch();
              }}
            />
          )}
          showsVerticalScrollIndicator={false}>
          {deletedAt !== null ? (
            <ThemedView type="backgroundElement" style={styles.deletedCard}>
              <ThemedText style={styles.deletedTitle}>Expense deleted</ThemedText>
              <ThemedText style={styles.deletedCopy} themeColor="textSecondary">
                You can undo this for {undoSeconds} second{undoSeconds === 1 ? '' : 's'}.
              </ThemedText>
              {mutationError ? <ThemedText themeColor="danger">{errorMessage(mutationError)}</ThemedText> : null}
              <Pressable
                disabled={restoreMutation.isPending || undoSeconds === 0}
                onPress={() => restoreMutation.mutate()}
                style={styles.undoButton}>
                <ThemedText style={styles.undoText} themeColor="primary">
                  {restoreMutation.isPending ? 'Restoring…' : 'Undo delete'}
                </ThemedText>
              </Pressable>
            </ThemedView>
          ) : null}
          {deletedAt === null && expenseQuery.isLoading ? (
            <ThemedText style={styles.centered} themeColor="textSecondary">Loading expense…</ThemedText>
          ) : null}
          {deletedAt === null && error ? (
            <QueryErrorCard
              error={error}
              onRetry={() => {
                void expenseQuery.refetch();
                if (expense?.group_id) void groupQuery.refetch();
              }}
              retrying={expenseQuery.isRefetching || groupQuery.isRefetching}
            />
          ) : null}
          {deletedAt === null && mutationError ? (
            <ThemedText themeColor="danger">{errorMessage(mutationError)}</ThemedText>
          ) : null}
          {deletedAt === null && expense ? (
            <>
              {expense.recurring_expense_id ? (
                <Pressable
                  onPress={() => router.push({
                    pathname: '/(app)/profile/recurring-expenses/[id]',
                    params: { id: expense.recurring_expense_id! },
                  })}>
                  <ThemedView type="backgroundSelected" style={styles.recurringCard}>
                    <View style={styles.recurringCopy}>
                      <ThemedText style={styles.recurringTitle}>Recurring expense</ThemedText>
                      <ThemedText style={styles.recurringText} themeColor="textSecondary">
                        This is one occurrence. Open the schedule to change future expenses.
                      </ThemedText>
                    </View>
                    <ThemedText style={styles.recurringChevron} themeColor="primary">›</ThemedText>
                  </ThemedView>
                </Pressable>
              ) : null}
              <ExpenseContent
                currentUserId={user.id}
                canManage={canManage}
                expense={expense}
                groupName={groupQuery.data?.name}

              />
            </>
          ) : null}
          {deletedAt === null && expense && canManage ? (
            <>
              {confirmingDelete ? (
                <ThemedView type="backgroundElement" style={styles.confirmCard}>
                  <ThemedText style={styles.confirmTitle}>Delete this expense?</ThemedText>
                  <ThemedText style={styles.deletedCopy} themeColor="textSecondary">
                    Balances will update immediately. You will have 30 seconds to undo.
                  </ThemedText>
                  <View style={styles.confirmActions}>
                    <Pressable onPress={() => setConfirmingDelete(false)} style={styles.confirmButton}>
                      <ThemedText style={styles.confirmAction} themeColor="textSecondary">Cancel</ThemedText>
                    </Pressable>
                    <Pressable
                      disabled={deleteMutation.isPending}
                      onPress={() => deleteMutation.mutate()}
                      style={styles.confirmButton}>
                      <ThemedText style={styles.confirmAction} themeColor="danger">
                        {deleteMutation.isPending ? 'Deleting…' : 'Delete'}
                      </ThemedText>
                    </Pressable>
                  </View>
                </ThemedView>
              ) : (
                <Pressable onPress={() => setConfirmingDelete(true)} style={styles.deleteButton}>
                  <ThemedText style={styles.deleteText} themeColor="danger">Delete expense</ThemedText>
                </Pressable>
              )}
            </>
          ) : null}
        </ScrollView>
      </SafeAreaView>
    </ThemedView>
  );
}

function ExpenseContent({
  canManage,
  currentUserId,
  expense,
  groupName,

}: {
  canManage: boolean;
  currentUserId: number;
  expense: Expense;
  groupName?: string;

}) {
  const net = expenseNetForUser(expense, currentUserId);
  const personalImpact = expense.expense_type === 'personal' ? 'Personal tracking entry · no balance impact'
    : net > 0 ? `You are owed ${formatMoney(net, expense.currency_code)}`
    : net < 0 ? `You owe ${formatMoney(-net, expense.currency_code)}` : 'No balance change for you';

  return (
    <>
      <ThemedView type="backgroundElement" style={styles.hero}>
        <ThemedText style={styles.description}>{expense.description}</ThemedText>
        <ThemedText style={styles.amount}>
          {formatMoney(expense.amount_minor, expense.currency_code)}
        </ThemedText>
        {personalImpact ? (
          <ThemedView type="backgroundSelected" style={styles.impactPill}>
            <ThemedText style={styles.impactText} themeColor="primary">{personalImpact}</ThemedText>
          </ThemedView>
        ) : null}
      </ThemedView>

      <SectionTitle title="Details" />
      <ThemedView type="backgroundElement" style={styles.detailCard}>
        <DetailRow label="Category" value={expense.category ? expense.category.split('_').join(' ') : expense.expense_type} />
        <Divider />
        <DetailRow label="Paid by" value={expensePayerLabel(expense)} />
        <Divider />
        <DetailRow
          label="Date"
          value={new Date(expense.occurred_at).toLocaleDateString(undefined, {
            year: 'numeric',
            month: 'long',
            day: 'numeric',
          })}
        />
        <Divider />
        <DetailRow
          label="Type"
          value={expense.expense_type === 'group' ? groupName ?? 'Group expense' : expense.expense_type === 'direct' ? '1-on-1' : 'Just for me'}
        />
      </ThemedView>

      {expense.splits.length > 0 ? (
        <>
          <SectionTitle title={`Split · ${splitTypeLabel(expense.splits[0].split_type)}`} />
          <ThemedView type="backgroundElement" style={styles.detailCard}>
            {expense.splits.filter((split) => split.included_in_split !== false).map((split, index) => (
              <View key={split.id}>
                {index > 0 ? <Divider /> : null}
                <View style={styles.splitRow}>
                  <View style={styles.splitCopy}>
                    <ThemedText style={styles.splitName}>
                      {(split.user_id ?? split.claimed_user_id) === currentUserId ? 'You' : split.name ?? 'Unknown'}
                    </ThemedText>
                    {splitValueLabel(split, expense) ? (
                      <ThemedText style={styles.splitValue} themeColor="textSecondary">
                        {splitValueLabel(split, expense)}
                      </ThemedText>
                    ) : null}
                  </View>
                  <ThemedText style={styles.splitAmount}>
                    {formatMoney(split.amount_owed_minor, expense.currency_code)}
                  </ThemedText>
                </View>
              </View>
            ))}
          </ThemedView>
        </>
      ) : null}

      {expense.item_split ? <Disclosure title={`Item breakdown · ${expense.item_split.items.length} items`}>
        {expense.item_split.items.map((item, index) => <View key={index} style={{ gap: 6 }}>
          <ThemedText style={{ fontWeight: '600' }}>{item.label} · {formatMoney(item.amount_minor, expense.currency_code)}</ThemedText>
          {item.quantity ? <ThemedText themeColor="textSecondary">Printed quantity: {item.quantity}</ThemedText> : null}
          <ThemedText themeColor="textSecondary">{item.weights.map(owner => {
            const person = expense.splits.find(person => owner.key === (person.user_id ? `user:${person.user_id}` : `placeholder:${person.placeholder_id}`));
            return `${person?.name ?? 'Former participant'} (${owner.weight} shares)`;
          }).join(', ')}</ThemedText>
        </View>)}
        {expense.item_split.adjustments.map((row, index) => <ThemedText key={index}>{row.label} · {formatMoney(row.amount_minor, expense.currency_code)}</ThemedText>)}
        <ThemedText themeColor="textSecondary">Shared adjustments: {expense.item_split.adjustment_split === 'equal' ? 'equally among item owners' : 'proportional to items'}. {canManage ? 'Use Edit to change items and assignments.' : ''}</ThemedText>
      </Disclosure> : null}

      {expense.currency_code !== expense.reporting_currency_code ? (
        <>
          <SectionTitle title="Conversion" />
          <ThemedView type="backgroundElement" style={styles.detailCard}>
            <DetailRow
              label="Reported amount"
              value={formatMoney(expense.reporting_amount_minor, expense.reporting_currency_code)}
            />
            <Divider />
            <DetailRow
              label="Captured rate"
              value={expense.exchange_rate
                ? `1 ${expense.currency_code} = ${Number(expense.exchange_rate).toLocaleString(undefined, { maximumFractionDigits: 12 })} ${expense.reporting_currency_code}`
                : 'Same currency'}
            />
            <Divider />
            <ThemedText themeColor="textSecondary">This is the rate saved with the expense. Later rate changes do not change this amount.</ThemedText>
            <DetailRow label="Rate source" value={rateSourceLabel(expense.exchange_rate_source)} />
            {expense.exchange_rate_effective_date ? (
              <>
                <Divider />
                <DetailRow
                  label="Rate date"
                  value={new Date(`${expense.exchange_rate_effective_date}T00:00:00`).toLocaleDateString(undefined, {
                    year: 'numeric',
                    month: 'short',
                    day: 'numeric',
                  })}
                />
              </>
            ) : null}
          </ThemedView>
        </>
      ) : null}

      {expense.group_id ? (
        <Pressable
          onPress={() => router.push({ pathname: '/(app)/groups/[id]', params: { id: expense.group_id! } })}
          style={styles.groupLink}>
          <ThemedText style={styles.groupLinkText} themeColor="primary">
            View {groupName ?? 'group'}
          </ThemedText>
        </Pressable>
      ) : null}
      <ExpenseDocuments expenseId={expense.id} canManage={canManage} initiallyOpen
        onReviewScan={scanId => router.push({ pathname: '/(app)/expenses/create', params: { expenseId: expense.id, scanId } })} />
    </>
  );
}

function splitTypeLabel(type: ExpenseSplit['split_type']) {
  return type === 'percentage' ? 'Percentage' : `${type.slice(0, 1).toUpperCase()}${type.slice(1)}`;
}

function splitValueLabel(split: ExpenseSplit, expense: Expense) {
  if (split.split_type === 'equal' || split.split_value === null) return null;
  if (split.split_type === 'exact') {
    return `Entered as ${formatMoney(Number(split.split_value), expense.currency_code)}`;
  }
  if (split.split_type === 'percentage') {
    return `${Number(split.split_value) / 100}%`;
  }
  return `${Number(split.split_value)} share${Number(split.split_value) === 1 ? '' : 's'}`;
}

function rateSourceLabel(source: string) {
  const labels: Record<string, string> = {
    expense: 'Expense-specific rate',
    group: 'Group override',
    provider: 'Default provider rate',
    same_currency: 'Same currency',
  };
  return labels[source] ?? source.split('_').join(' ');
}

function SectionTitle({ title }: { title: string }) {
  return <ThemedText style={styles.sectionTitle}>{title}</ThemedText>;
}

function DetailRow({ label, value }: { label: string; value: string }) {
  return (
    <View style={styles.detailRow}>
      <ThemedText style={styles.detailLabel} themeColor="textSecondary">{label}</ThemedText>
      <ThemedText style={styles.detailValue}>{value}</ThemedText>
    </View>
  );
}

function Divider() {
  return <View style={styles.divider} />;
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  safeArea: { flex: 1 },
  header: { minHeight: 60, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: Spacing.four },
  headerAction: { fontSize: 14, fontWeight: '600' },
  headerTitle: { fontSize: 17, fontWeight: '600' },
  headerSpacer: { width: 48 },
  content: { padding: Spacing.four, paddingBottom: 80, gap: 12, maxWidth: 680, width: '100%', alignSelf: 'center' },
  centered: { textAlign: 'center', paddingVertical: 50 },
  recurringCard: { borderRadius: 16, padding: 16, flexDirection: 'row', alignItems: 'center', gap: 12 },
  recurringCopy: { flex: 1, gap: 2 },
  recurringTitle: { fontSize: 14, fontWeight: '600' },
  recurringText: { fontSize: 12, lineHeight: 18 },
  recurringChevron: { fontSize: 25, fontWeight: '600' },
  hero: { backgroundColor: 'transparent', paddingVertical: 24, alignItems: 'center', gap: 10 },
  description: { fontSize: 24, lineHeight: 32, fontWeight: '600', textAlign: 'center' },
  amount: { fontSize: 36, lineHeight: 46, fontWeight: '500', marginVertical: 8, fontVariant: ['tabular-nums'], textAlign: 'center' },
  impactPill: { borderRadius: 14, paddingHorizontal: 13, paddingVertical: 8, marginTop: 4 },
  impactText: { fontSize: 13, fontWeight: '600' },


  sectionTitle: { fontSize: 17, lineHeight: 24, fontWeight: '600', marginTop: 10 },
  detailCard: { borderRadius: 16, paddingHorizontal: 16 },
  detailRow: { minHeight: 58, flexDirection: 'row', alignItems: 'center', gap: 16 },
  detailLabel: { fontSize: 13, flex: 1 },
  detailValue: { fontSize: 13, fontWeight: '600', textAlign: 'right', flex: 2 },
  divider: { height: StyleSheet.hairlineWidth, backgroundColor: '#7A8498', opacity: 0.3 },
  splitRow: { minHeight: 64, flexDirection: 'row', alignItems: 'center', gap: 12 },
  splitCopy: { flex: 1, gap: 2 },
  splitName: { fontSize: 14, fontWeight: '600' },
  splitValue: { fontSize: 12 },
  splitAmount: { fontSize: 14, fontWeight: '600' },
  groupLink: { minHeight: 48, alignItems: 'center', justifyContent: 'center', marginTop: 6 },
  groupLinkText: { fontSize: 14, fontWeight: '600' },
  deleteButton: { minHeight: 48, alignItems: 'center', justifyContent: 'center', marginTop: 10 },
  deleteText: { fontSize: 14, fontWeight: '600' },
  confirmCard: { borderRadius: 16, padding: 18, gap: 8, marginTop: 8 },
  confirmTitle: { fontSize: 17, lineHeight: 23, fontWeight: '600' },
  confirmActions: { flexDirection: 'row', justifyContent: 'flex-end', gap: 12, marginTop: 6 },
  confirmButton: { minHeight: 42, justifyContent: 'center', paddingHorizontal: 12 },
  confirmAction: { fontSize: 14, fontWeight: '600' },
  deletedCard: { borderRadius: 24, padding: 22, gap: 9, marginTop: 20 },
  deletedTitle: { fontSize: 21, lineHeight: 28, fontWeight: '600' },
  deletedCopy: { fontSize: 14, lineHeight: 20 },
  undoButton: { minHeight: 48, alignItems: 'center', justifyContent: 'center', marginTop: 5 },
  undoText: { fontSize: 15, fontWeight: '600' },
});
