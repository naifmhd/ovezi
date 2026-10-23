import { ExpenseDocuments } from '@/components/expense-documents';
import { ItemSplitEditor } from '@/components/item-split-editor';
import { calculateItemSplit } from '@/lib/item-split';
import type { ItemSplit, ReviewedScan } from '@/lib/expense-documents-api';
import { KeyboardSafeView } from '@/components/keyboard-safe-view';
import { SymbolView } from 'expo-symbols';
import { ExpenseEditorSheet, ExpenseOptionRow, ExpenseSelectionRow } from '@/components/expense-editor-controls';
import { ExpenseGroupPicker } from '@/components/expense-group-picker';
import { ExpenseCategoryPicker } from '@/components/expense-category-picker';
import { LendingAction } from '@/components/lending-ui';
import { ViewFilter } from '@/components/ui/screen-controls';
import { TextInput } from '@/components/ui/text-input';
import { HeaderAction } from '@/components/ui/header-action';
import { QueryErrorCard } from '@/components/query-error-card';
import { ChoiceChip } from '@/components/ui/choice-chip';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { router, useLocalSearchParams } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { useReducedMotion } from 'react-native-reanimated';
import {
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  useWindowDimensions,
  View,
} from 'react-native';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';

import { FormField } from '@/components/auth/form-field';
import { PrimaryButton } from '@/components/auth/primary-button';
import { CurrencyPicker } from '@/components/currency-picker';
import { NativeDateField } from '@/components/native-date-field';
import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { AnimatedPressable } from '@/components/ui/animated-pressable';
import { PlatformMaterial } from '@/components/ui/platform-material';
import { DEFAULT_CURRENCY_CODE } from '@/constants/currencies';
import { Radius, Spacing } from '@/constants/theme';
import { ApiError, errorMessage } from '@/lib/api-client';
import {
  createExpense,
  fetchExpense,
  type ExpenseParticipantInput,
  type UpdateExpenseInput,
  updateExpense,
} from '@/lib/expenses-api';
import { splitAllocationPreview, remainingAllocation, distributeUnassigned } from '@/lib/expense-split';
import { currencyFractionDigits, formatMoney, minorAmountInput, parseDecimalToInteger } from '@/lib/format';
import { fetchFriends } from '@/lib/friends-api';
import { fetchGroup } from '@/lib/groups-api';
import { successHaptic } from '@/lib/haptics';
import { useTheme } from '@/hooks/use-theme';
import { createPlaceholder, fetchPlaceholders } from '@/lib/placeholders-api';
import {
  createRecurringExpense,
  type RecurringExpenseInput,
} from '@/lib/recurring-expenses-api';
import { useAuthStore } from '@/stores/auth-store';
import {
  type ExpenseDraftParticipant,
  useExpenseDraftStore,
} from '@/stores/expense-draft-store';
import type { GroupMember, RecurrenceFrequency, SplitType } from '@/types/api';

type ParticipantDraft = ExpenseDraftParticipant;

type Destination = 'personal' | 'direct' | 'group';

type ExpenseSubmissionInput = UpdateExpenseInput & {
  frequency?: RecurrenceFrequency;
  ends_on?: string;
};

const splitOptions: { value: SplitType; label: string }[] = [
  { value: 'equal', label: 'Equal' },
  { value: 'exact', label: 'Exact' },
  { value: 'percentage', label: 'Percent' },
  { value: 'shares', label: 'Shares' },
];

function dateInputValue(date: Date) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function occurrenceISOString(value: string) {
  const match = value.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return null;

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(year, month - 1, day, 12);
  if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day) {
    return null;
  }

  return date.toISOString();
}

function memberDraft(member: GroupMember): ParticipantDraft {
  if (member.user) {
    return {
      key: `user:${member.user.id}`,
      name: member.user.name,
      userId: member.user.id,
      selected: true,
      value: '',
    };
  }

  return {
    key: `placeholder:${member.placeholder!.id}`,
    name: member.placeholder!.name,
    placeholderId: member.placeholder!.id,
    selected: true,
    value: '',
  };
}

export default function CreateExpenseScreen() {
  const params = useLocalSearchParams<{
    expenseId?: string | string[];
    scanId?: string;
    friendId?: string | string[];
    groupId?: string | string[];
  }>();
  const rawGroupId = Array.isArray(params.groupId) ? params.groupId[0] : params.groupId;
  const rawExpenseId = Array.isArray(params.expenseId) ? params.expenseId[0] : params.expenseId;
  const rawFriendId = Array.isArray(params.friendId) ? params.friendId[0] : params.friendId;
  const initialGroupId = Number(rawGroupId);
  const expenseId = Number(rawExpenseId);
  const initialFriendId = Number(rawFriendId);
  const hasInitialGroup = Number.isInteger(initialGroupId) && initialGroupId > 0;
  const isEditing = Number.isInteger(expenseId) && expenseId > 0;
  const hasInitialFriend = Number.isInteger(initialFriendId) && initialFriendId > 0;
  const token = useAuthStore((state) => state.token)!;
  const user = useAuthStore((state) => state.user)!;
  const defaultCurrencyCode = user.default_currency_code ?? DEFAULT_CURRENCY_CODE;
  const savedDraft = useExpenseDraftStore((state) => state.draft);
  const draftHydrated = useExpenseDraftStore((state) => state.hydrated);
  const saveDraft = useExpenseDraftStore((state) => state.saveDraft);
  const clearDraft = useExpenseDraftStore((state) => state.clearDraft);
  const theme = useTheme();
  const queryClient = useQueryClient();
  const [destination, setDestination] = useState<Destination>(
    hasInitialGroup ? 'group' : hasInitialFriend ? 'direct' : 'group',
  );
  const [selectedGroupId, setSelectedGroupId] = useState<number | null>(
    hasInitialGroup ? initialGroupId : null,
  );
  const [selectedPlaceholderId, setSelectedPlaceholderId] = useState<number | null>(null);
  const [selectedFriendId, setSelectedFriendId] = useState<number | null>(
    hasInitialFriend ? initialFriendId : null,
  );
  const [showGuestForm, setShowGuestForm] = useState(false);
  const [guestName, setGuestName] = useState('');
  const [guestContactType, setGuestContactType] = useState<'email' | 'phone'>('email');
  const [guestContactValue, setGuestContactValue] = useState('');
  const [documentIds, setDocumentIds] = useState<number[]>([]);
  const [appliedScanId, setAppliedScanId] = useState<number | null>(null);
  const [paymentConfirmed, setPaymentConfirmed] = useState(false);
  const [documentsBusy, setDocumentsBusy] = useState(false);
  const [itemSplit, setItemSplit] = useState<ItemSplit | null>(null);
  const [showItemEditor, setShowItemEditor] = useState(false);
  const [description, setDescription] = useState('');
  const { fontScale } = useWindowDimensions();
  const accessibilityText = fontScale >= 2;
  const valueInputHeight = Math.max(48, Math.ceil(24 * fontScale) + 16);
  const [amount, setAmount] = useState('');
  const [currency, setCurrency] = useState(defaultCurrencyCode);
  const [category, setCategory] = useState('');
  const [occurredOn, setOccurredOn] = useState(dateInputValue(new Date()));
  const [splitType, setSplitType] = useState<SplitType>('equal');
  const [participantOverrides, setParticipantOverrides] = useState<ParticipantDraft[] | null>(null);
  const [payerKey, setPayerKey] = useState('');
  const [multiplePayers, setMultiplePayers] = useState(false);
  const [currencyTouched, setCurrencyTouched] = useState(false);
  const [expenseRate, setExpenseRate] = useState('');
  const [recalculateRate, setRecalculateRate] = useState(false);
  const [recurrenceFrequency, setRecurrenceFrequency] = useState<RecurrenceFrequency | null>(null);
  const [recurrenceEndsOn, setRecurrenceEndsOn] = useState('');
  const [formError, setFormError] = useState<string | null>(null);
  const [duplicateInput, setDuplicateInput] = useState<ExpenseSubmissionInput | null>(null);
  const [draftDecisionMade, setDraftDecisionMade] = useState(false);
  const [showDetails, setShowDetails] = useState(false);
  const [showDestinationPicker, setShowDestinationPicker] = useState(false);
  const [showPayerEditor, setShowPayerEditor] = useState(false);
  const [showDateEditor, setShowDateEditor] = useState(false);
  const [showCategoryPicker, setShowCategoryPicker] = useState(false);
  const [showSplitMethods, setShowSplitMethods] = useState(false);
  const [destinationChosen, setDestinationChosen] = useState(hasInitialGroup || hasInitialFriend || isEditing);
  const insets = useSafeAreaInsets();
  const reduceMotion = useReducedMotion();
  const [showSplitEditor, setShowSplitEditor] = useState(false);
  const initializedExpenseId = useRef<number | null>(null);

  const expenseQuery = useQuery({
    queryKey: ['expense', expenseId],
    queryFn: () => fetchExpense(token, expenseId),
    enabled: isEditing,
  });
  const editingExpense = expenseQuery.data;

  const groupQuery = useQuery({
    queryKey: ['group', selectedGroupId],
    queryFn: () => fetchGroup(token, selectedGroupId!),
    enabled: destination === 'group' && selectedGroupId !== null,
  });
  const placeholdersQuery = useQuery({
    queryKey: ['placeholders'],
    queryFn: () => fetchPlaceholders(token),
  });
  const friendsQuery = useQuery({
    queryKey: ['friends'],
    queryFn: () => fetchFriends(token),
  });
  const group = groupQuery.data;
  const allPlaceholders = placeholdersQuery.data?.data ?? [];
  const placeholders = allPlaceholders.filter((item) => !item.is_claimed);
  const selectedPlaceholder = allPlaceholders.find((item) => item.id === selectedPlaceholderId);
  const friends = (friendsQuery.data ?? []).filter((item) => item.status === 'accepted');
  const selectedFriend = friends.find((item) => item.friend.id === selectedFriendId)?.friend;
  let defaultParticipants: ParticipantDraft[] = [];
  if (destination === 'group') defaultParticipants = (group?.members ?? []).filter((member) => !member.user?.is_deleted).map(memberDraft);
  if (destination === 'direct' && (selectedPlaceholder || selectedFriend)) {
    defaultParticipants = [
      {
        key: `user:${user.id}`,
        name: user.name,
        userId: user.id,
        selected: true,
        value: '',
      },
      selectedFriend
        ? {
            key: `user:${selectedFriend.id}`,
            name: selectedFriend.name,
            userId: selectedFriend.id,
            selected: true,
            value: '',
          }
        : {
            key: `placeholder:${selectedPlaceholder!.id}`,
            name: selectedPlaceholder!.name,
            placeholderId: selectedPlaceholder!.id,
            selected: true,
            value: '',
          },
    ];
  }
  const participants = participantOverrides ? [
    ...participantOverrides,
    ...defaultParticipants.filter((participant) => !participantOverrides.some((saved) => saved.key === participant.key)).map((participant) => ({ ...participant, selected: false })),
  ] : defaultParticipants;
  const selectedParticipants = participants.filter((participant) => participant.selected);
  const effectivePayerKey = (multiplePayers ? participants.find((participant) => (parseDecimalToInteger(participant.paidValue ?? '', currencyFractionDigits(currency)) ?? 0) > 0)?.key : payerKey) || (
    participants.find((participant) => participant.userId === user.id)?.key
      ?? participants[0]?.key
      ?? ''
  );
  const selectedCurrency = !currencyTouched && destination === 'group' && group
    ? group.reporting_currency_code
    : currency;
  const effectiveCurrency = selectedCurrency ?? defaultCurrencyCode;
  const reportingCurrency = editingExpense?.reporting_currency_code
    ?? group?.reporting_currency_code
    ?? defaultCurrencyCode;
  const rateNeeded = Boolean(
    destination !== 'personal'
      && effectiveCurrency.trim().toUpperCase() !== reportingCurrency,
  );
  const previewCurrency = effectiveCurrency.trim().toUpperCase();
  const previewFractionDigits = currencyFractionDigits(previewCurrency);
  const previewAllocations = splitAllocationPreview(
    parseDecimalToInteger(amount, previewFractionDigits),
    splitType,
    selectedParticipants,
    effectivePayerKey,
    previewFractionDigits,
  );
  const payerName = participants.find(
    (participant) => participant.key === effectivePayerKey,
  )?.name;
  const previewAmount = parseDecimalToInteger(amount, previewFractionDigits);
  const splitRemainder = remainingAllocation(splitType === 'percentage' ? 10_000 : previewAmount, selectedParticipants.map((p) => p.value), splitType === 'percentage' ? 2 : previewFractionDigits);
  const paymentRemainder = remainingAllocation(previewAmount, participants.map((p) => p.paidValue ?? ''), previewFractionDigits);
  const roundingName = selectedParticipants.find((p) => p.key === effectivePayerKey)?.name ?? selectedParticipants[0]?.name;
  const draftBelongsToAnotherUser = Boolean(
    draftHydrated && savedDraft && savedDraft.userId !== user.id,
  );
  const draftRequiresDecision = Boolean(
    !isEditing
      && draftHydrated
      && savedDraft?.userId === user.id
      && !draftDecisionMade,
  );

  useEffect(() => {
    if (!editingExpense || initializedExpenseId.current === editingExpense.id) return;

    const initializationTimer = setTimeout(() => {
      initializedExpenseId.current = editingExpense.id;
      setDestination(editingExpense.expense_type);
      setSelectedGroupId(editingExpense.group_id);
      setDescription(editingExpense.description);
      setAmount(minorAmountInput(editingExpense.amount_minor, editingExpense.currency_code));
      setCurrency(editingExpense.currency_code);
      setCurrencyTouched(true);
      setCategory(editingExpense.category ?? '');
      setOccurredOn(dateInputValue(new Date(editingExpense.occurred_at)));
      const existingSplitType = editingExpense.splits[0]?.split_type ?? 'equal';
      setSplitType(existingSplitType);
      setItemSplit(editingExpense.item_split ?? null);
      setParticipantOverrides(editingExpense.splits.map((split) => ({
        key: split.user_id ? `user:${split.user_id}` : `placeholder:${split.placeholder_id}`,
        name: split.name ?? 'Unknown',
        ...(split.user_id ? { userId: split.user_id } : {}),
        ...(split.placeholder_id ? { placeholderId: split.placeholder_id } : {}),
        selected: split.included_in_split !== false,
        paidValue: split.amount_paid_minor == null ? '' : minorAmountInput(split.amount_paid_minor, editingExpense.currency_code),
        value: split.split_value === null
          ? ''
          : existingSplitType === 'exact'
            ? minorAmountInput(Number(split.split_value), editingExpense.currency_code)
            : existingSplitType === 'percentage'
              ? String(Number(split.split_value) / 100)
              : String(Number(split.split_value)),
      })));
      setMultiplePayers(editingExpense.splits.filter((split) => (split.amount_paid_minor ?? 0) > 0).length > 1);
      setPayerKey(
        editingExpense.payer.user_id
          ? `user:${editingExpense.payer.user_id}`
          : `placeholder:${editingExpense.payer.placeholder_id}`,
      );
      if (editingExpense.expense_type === 'direct') {
        const otherUser = editingExpense.splits.find(
          (split) => split.user_id !== null && split.user_id !== user.id,
        );
        const otherPlaceholder = editingExpense.splits.find((split) => split.placeholder_id !== null);
        setSelectedFriendId(otherUser?.user_id ?? null);
        setSelectedPlaceholderId(otherPlaceholder?.placeholder_id ?? null);
      }
    }, 0);

    return () => clearTimeout(initializationTimer);
  }, [editingExpense, user.id]);

  useEffect(() => {
    if (isEditing || !draftHydrated || savedDraft) return;
    // A draft created during this visit must not become a "resume" prompt.
    const timer = setTimeout(() => setDraftDecisionMade(true), 0);
    return () => clearTimeout(timer);
  }, [draftHydrated, isEditing, savedDraft]);

  useEffect(() => {
    if (draftBelongsToAnotherUser) clearDraft();
  }, [clearDraft, draftBelongsToAnotherUser]);

  useEffect(() => {
    if (isEditing || !draftHydrated || draftRequiresDecision || draftBelongsToAnotherUser) return;

    const meaningful = Boolean(
      description.trim()
        || amount.trim()
        || category
        || selectedGroupId
        || selectedPlaceholderId
        || selectedFriendId
        || participantOverrides
        || recurrenceFrequency
        || documentIds.length > 0,
    );
    const timer = setTimeout(() => {
      if (!meaningful) {
        clearDraft();
        return;
      }

      saveDraft({
        userId: user.id,
        destination,
        destinationChosen,
        selectedGroupId,
        selectedPlaceholderId,
        selectedFriendId,
        description,
        amount,
        currency: effectiveCurrency,
        category,
        occurredOn,
        splitType,
        participants: participantOverrides,
        payerKey,
        multiplePayers,
        expenseRate,
        recalculateRate,
        recurrenceFrequency,
        recurrenceEndsOn,
        documentIds, appliedScanId, paymentConfirmed, itemSplit,
        savedAt: new Date().toISOString(),
      });
    }, 400);

    return () => clearTimeout(timer);
  }, [
    amount,
    documentIds, appliedScanId, paymentConfirmed, itemSplit,
    category,
    clearDraft,
    description,
    destination,
    destinationChosen,
    draftBelongsToAnotherUser,
    draftHydrated,
    draftRequiresDecision,
    effectiveCurrency,
    expenseRate,
    isEditing,
    occurredOn,
    participantOverrides,
    payerKey,
    multiplePayers,
    recalculateRate,
    recurrenceEndsOn,
    recurrenceFrequency,
    saveDraft,
    selectedFriendId,
    selectedGroupId,
    selectedPlaceholderId,
    splitType,
    user.id,
  ]);

  function resumeDraft() {
    if (!savedDraft || savedDraft.userId !== user.id) return;

    setDestinationChosen(savedDraft.destinationChosen ?? true);
    setShowDestinationPicker(savedDraft.destinationChosen === false);
    setDestination(savedDraft.destination);
    setSelectedGroupId(savedDraft.selectedGroupId);
    setSelectedPlaceholderId(savedDraft.selectedPlaceholderId);
    setSelectedFriendId(savedDraft.selectedFriendId);
    setDocumentIds(savedDraft.documentIds ?? []);
    setAppliedScanId(savedDraft.appliedScanId ?? null);
    setPaymentConfirmed(savedDraft.paymentConfirmed ?? false);
    setItemSplit(savedDraft.itemSplit ?? null);
    setDescription(savedDraft.description);
    setAmount(savedDraft.amount);
    setCurrency(savedDraft.currency);
    setCurrencyTouched(true);
    setCategory(savedDraft.category);
    setOccurredOn(savedDraft.occurredOn);
    setSplitType(savedDraft.splitType);
    setParticipantOverrides(savedDraft.participants);
    setPayerKey(savedDraft.payerKey);
    setMultiplePayers(savedDraft.multiplePayers ?? false);
    setExpenseRate(savedDraft.expenseRate);
    setRecalculateRate(savedDraft.recalculateRate);
    setRecurrenceFrequency(savedDraft.recurrenceFrequency ?? null);
    setRecurrenceEndsOn(savedDraft.recurrenceEndsOn ?? '');
    setDraftDecisionMade(true);
  }

  function discardDraft() {
    clearDraft();
    setDraftDecisionMade(true);
  }

  const placeholderMutation = useMutation({
    mutationFn: () => createPlaceholder(token, {
      name: guestName.trim(),
      contactType: guestContactType,
      contactValue: guestContactValue.trim(),
    }),
    onSuccess: async (placeholder) => {
      await queryClient.invalidateQueries({ queryKey: ['placeholders'] });
      setSelectedPlaceholderId(placeholder.id);
      setParticipantOverrides(null);
      setShowGuestForm(false);
      setGuestName('');
      setGuestContactValue('');
      setFormError(null);
    },
  });

  const mutation = useMutation({
    mutationFn: async (input: ExpenseSubmissionInput) => {
      if (isEditing) return updateExpense(token, expenseId, input);
      if (input.frequency) {
        const created = await createRecurringExpense(token, input as RecurringExpenseInput);
        return created.expense;
      }
      return createExpense(token, input);
    },
    onSuccess: async (expense) => {
      successHaptic();
      if (!isEditing) clearDraft();
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['expenses'] }),
        queryClient.invalidateQueries({ queryKey: ['group-spending'] }),
        queryClient.invalidateQueries({ queryKey: ['activity'] }),
        queryClient.invalidateQueries({ queryKey: ['group-balances'] }),
        queryClient.invalidateQueries({ queryKey: ['dashboard-balances'] }),
        queryClient.invalidateQueries({ queryKey: ['recurring-expenses'] }),
        queryClient.invalidateQueries({ queryKey: ['expense-categories'] }),
        queryClient.invalidateQueries({ queryKey: ['expense-documents'] }),
      ]);
      if (isEditing) {
        queryClient.setQueryData(['expense', expense.id], expense);
        router.replace({ pathname: '/(app)/expenses/[id]', params: { id: expense.id } });
      } else if (expense.group_id) {
        router.replace({ pathname: '/(app)/groups/[id]', params: { id: expense.group_id } });
      } else {
        router.back();
      }
    },
    onError: (error, input) => {
      if (!isEditing && error instanceof ApiError && error.status === 409 && error.errors.duplicate) {
        setDuplicateInput(input);
      }
    },
  });

  function selectDestination(nextDestination: Destination, groupId: number | null = null) {
    setDestinationChosen(true);
    setShowDestinationPicker(false);
    setDestination(nextDestination);
    setSelectedGroupId(groupId);
    setSelectedPlaceholderId(null);
    setSelectedFriendId(null);
    setParticipantOverrides(null);
    setSplitType('equal');
    setItemSplit(null);
    setPayerKey('');
    setMultiplePayers(false);
    setCurrency(defaultCurrencyCode);
    setCurrencyTouched(false);
    setExpenseRate('');
    setRecurrenceFrequency(null);
    setRecurrenceEndsOn('');
    setShowGuestForm(false);
    setFormError(null);
  }

  function selectPlaceholder(placeholderId: number) {
    setSelectedPlaceholderId(placeholderId);
    setSelectedFriendId(null);
    setParticipantOverrides(null);
    setPayerKey('');
    setMultiplePayers(false);
    setFormError(null);
  }

  function selectFriend(friendId: number) {
    setSelectedFriendId(friendId);
    setSelectedPlaceholderId(null);
    setParticipantOverrides(null);
    setPayerKey('');
    setMultiplePayers(false);
    setFormError(null);
  }

  function saveGuest() {
    setFormError(null);
    if (!guestName.trim()) return setFormError('Enter a name for this person.');
    if (!guestContactValue.trim()) {
      return setFormError(`Enter their ${guestContactType === 'email' ? 'email address' : 'phone number'}.`);
    }
    placeholderMutation.mutate();
  }

  function toggleParticipant(key: string) {
    setFormError(null);
    const next = participants.map((participant) =>
      participant.key === key
        ? { ...participant, selected: !participant.selected, value: '' }
        : participant,
    );
    setParticipantOverrides(next);
  }

  function updateParticipantValue(key: string, value: string) {
    setFormError(null);
    setParticipantOverrides(
      participants.map((participant) =>
        participant.key === key ? { ...participant, value } : participant,
      ),
    );
  }

  function updatePaidValue(key: string, paidValue: string) {
    setFormError(null);
    setParticipantOverrides(participants.map((participant) => participant.key === key ? { ...participant, paidValue } : participant));
  }

  function fillRemainingSplits() {
    setFormError(null);
    const total = splitType === 'percentage' ? 10_000 : previewAmount;
    if (total === null) return;
    const digits = splitType === 'percentage' ? 2 : previewFractionDigits;
    const values = distributeUnassigned(total, selectedParticipants.map((p) => p.value), digits);
    if (!values) return;
    const byKey = new Map(selectedParticipants.map((p, i) => [p.key, splitType === 'percentage' ? String(values[i] / 100) : minorAmountInput(values[i], previewCurrency)]));
    setParticipantOverrides(participants.map((p) => ({ ...p, value: byKey.get(p.key) ?? p.value })));
  }

  function buildParticipants(fractionDigits: number): ExpenseParticipantInput[] | null {
    const result: ExpenseParticipantInput[] = [];

    for (const participant of participants.filter((p) => p.selected || multiplePayers || p.key === effectivePayerKey)) {
      let value: number | undefined;
      if (participant.selected && splitType === 'exact') value = parseDecimalToInteger(participant.value, fractionDigits) ?? undefined;
      if (participant.selected && splitType === 'percentage') {
        const percentage = parseDecimalToInteger(participant.value, 2);
        value = percentage !== null && percentage > 0 ? percentage : undefined;
      }
      if (participant.selected && splitType === 'shares') {
        const parsed = Number(participant.value);
        value = Number.isSafeInteger(parsed) && parsed > 0 ? parsed : undefined;
      }
      if (participant.selected && splitType !== 'equal' && value === undefined) return null;
      const paidAmount = multiplePayers ? parseDecimalToInteger(participant.paidValue?.trim() || '0', fractionDigits) : participant.key === effectivePayerKey ? parseDecimalToInteger(amount, fractionDigits) : 0;
      if (multiplePayers && paidAmount === null) return null;

      result.push({
        included_in_split: participant.selected,
        amount_paid_minor: paidAmount!,
        ...(participant.userId ? { user_id: participant.userId } : {}),
        ...(participant.placeholderId ? { placeholder_id: participant.placeholderId } : {}),
        ...(value === undefined ? {} : { value }),
      });
    }

    return result;
  }

  function submit() {
    if (documentsBusy) { setFormError('Wait for the document upload or removal to finish.'); return; }
    if (!destinationChosen) { setShowDestinationPicker(true); return setFormError('Choose a group for this expense.'); }
    setFormError(null);
    setDuplicateInput(null);
    const currencyCode = effectiveCurrency.trim().toUpperCase();
    const fractionDigits = currencyFractionDigits(currencyCode);
    const amountMinor = parseDecimalToInteger(amount, fractionDigits);
    const occurredAt = occurrenceISOString(occurredOn);
    if (!description.trim()) return setFormError('Enter what the expense was for.');
    if (currencyCode.length !== 3) return setFormError('Enter a valid three-letter currency code.');
    if (!amountMinor || amountMinor < 1) return setFormError('Enter a valid amount.');
    if (!occurredAt) return setFormError('Enter a valid date in YYYY-MM-DD format.');
    if (!isEditing && recurrenceFrequency && recurrenceEndsOn) {
      const endsOn = occurrenceISOString(recurrenceEndsOn);
      if (!endsOn) return setFormError('Enter a valid repeat end date in YYYY-MM-DD format.');
      if (endsOn <= occurredAt) {
        return setFormError('The repeat end date must be after the first expense date.');
      }
    }

    const documentInput = {
      document_ids: documentIds,
      ...(appliedScanId ? { applied_scan_id: appliedScanId, payment_confirmed: paymentConfirmed } : {}),
      ...(isEditing ? { expected_version: editingExpense?.lock_version } : {}),
      item_split: itemSplit,
    };
    if (itemSplit) {
      if (itemSplit.currency_code !== currencyCode) return setFormError('Review the item amounts after changing the currency.');
      try { calculateItemSplit(itemSplit, amountMinor, participants.map(p => p.key)); }
      catch (e) { setShowItemEditor(true); return setFormError((e as Error).message); }
    }
    const recurrenceInput = !isEditing && recurrenceFrequency
      ? {
          frequency: recurrenceFrequency,
          ...(recurrenceEndsOn ? { ends_on: recurrenceEndsOn } : {}),
        }
      : {};

    if (destination === 'personal') {
      mutation.mutate({
        expense_type: 'personal',
        payer_user_id: user.id,
        amount_minor: amountMinor,
        currency_code: currencyCode,
        description: description.trim(),
        category: category.trim().toLowerCase(),
        occurred_at: occurredAt,
        ...recurrenceInput,
        ...documentInput,
        ...(isEditing ? { recalculate_rate: recalculateRate } : {}),
      });
      return;
    }

    if (destination === 'group' && !group) return setFormError('The group is still loading.');
    if (destination === 'direct' && !selectedPlaceholder && !selectedFriend) {
      return setFormError('Choose or add the person sharing this expense.');
    }
    if (selectedParticipants.length === 0) { setShowSplitEditor(true); return setFormError('Select at least one participant.'); }
    const payer = participants.find((participant) => participant.key === effectivePayerKey);
    if (!payer) return setFormError('Select who paid for this expense.');
    if (multiplePayers && paymentRemainder !== 0) { setShowPayerEditor(true); return setFormError('The amounts paid must equal the expense total.'); }
    const participantInput = buildParticipants(fractionDigits);
    if (!participantInput) { setShowSplitEditor(true); return setFormError(`Enter a valid value for every ${splitType} split. Use Fill unassigned to divide the remaining amount.`); }
    const valueTotal = participantInput.reduce((total, participant) => total + (participant.value ?? 0), 0);
    if (splitType === 'exact' && valueTotal !== amountMinor) {
      setShowSplitEditor(true);
      return setFormError(`${formatMoney(Math.abs(amountMinor - valueTotal), currencyCode)} ${valueTotal > amountMinor ? 'over the total' : 'still to assign'}. Adjust the shares below.`);
    }
    if (splitType === 'percentage' && valueTotal !== 10_000) {
      setShowSplitEditor(true); return setFormError('Percentage splits must total 100%.');
    }


    mutation.mutate({
      expense_type: destination,
      ...(destination === 'group' && group ? { group_id: group.id } : {}),
      ...(payer.userId ? { payer_user_id: payer.userId } : {}),
      ...(payer.placeholderId ? { payer_placeholder_id: payer.placeholderId } : {}),
      amount_minor: amountMinor,
      currency_code: currencyCode,
      description: description.trim(),
      category: category.trim().toLowerCase(),
      occurred_at: occurredAt,
      split_type: splitType,
      participants: participantInput,
      ...recurrenceInput,
      ...documentInput,
      ...(rateNeeded && expenseRate.trim() ? { expense_rate: expenseRate.trim() } : {}),
      ...(isEditing ? {
        recalculate_rate: recalculateRate
          || effectiveCurrency.trim().toUpperCase() !== editingExpense?.currency_code,
      } : {}),
    });
  }

  function applyDocumentReview(review: ReviewedScan) {
    if (review.category) setCategory(review.category);
    setDescription(review.description); setAmount(review.amount); setCurrency(review.currency); setCurrencyTouched(true); setOccurredOn(review.date);
    setDocumentIds(ids => [...new Set([...ids, review.documentId])]); setAppliedScanId(review.scanId); setPaymentConfirmed(review.paymentConfirmed);
    setItemSplit(destination === 'personal' ? null : review.itemSplit);
    if (review.itemSplit && destination !== 'personal' && participants.length > 0) setShowItemEditor(true);
    setFormError(null);
  }

  const contextError = expenseQuery.error ?? groupQuery.error ?? placeholdersQuery.error ?? friendsQuery.error;
  const requiredContextUnavailable = (isEditing && !editingExpense) || (destinationChosen && destination === 'group' && !group);
  async function retryContext() {
    await Promise.all([
      ...(isEditing ? [expenseQuery.refetch()] : []),
      ...(selectedGroupId && destination === 'group' ? [groupQuery.refetch()] : []), placeholdersQuery.refetch(), friendsQuery.refetch(),
    ]);
  }
  const visibleError = formError
    ?? (placeholderMutation.error ? errorMessage(placeholderMutation.error) : null)
    ?? (friendsQuery.error ? errorMessage(friendsQuery.error) : null)
    ?? (mutation.error && !duplicateInput ? errorMessage(mutation.error) : null);

  // Keep the title and group scrollable at accessibility sizes so the keyboard
  // cannot squeeze the form out between a tall heading and its save action.
  const heading = (
    <View style={{ flex: accessibilityText ? 0 : 1, alignItems: 'center', minWidth: 0 }}>
      <ThemedText accessibilityRole="header" style={[styles.headerTitle, { textAlign: 'center' }]}>{isEditing ? 'Edit expense' : 'Add expense'}</ThemedText>
      <AnimatedPressable accessibilityRole="button" accessibilityLabel={`Group: ${group?.name ?? (destination === 'direct' ? '1-on-1' : destination === 'personal' ? 'Personal' : 'Choose a group')}`} disabled={isEditing || destination !== 'group'} onPress={() => setShowDestinationPicker(true)} style={{ minHeight: 48, flexDirection: 'row', alignItems: 'center', gap: 6, maxWidth: '100%' }}>
        <ThemedText themeColor="interactive" numberOfLines={1} style={{ flexShrink: 1 }}>{group?.name ?? (destination === 'direct' ? '1-on-1' : destination === 'personal' ? 'Personal' : 'Choose a group')}</ThemedText>
        {!isEditing && destination === 'group' ? <SymbolView name={{ ios: 'chevron.down', android: 'expand_more', web: 'expand_more' }} size={16} tintColor={theme.interactive} /> : null}
      </AnimatedPressable>
    </View>
  );

  const saveAction = <View style={{ gap: Spacing.two }}>
    {visibleError ? (
      <ThemedText accessibilityLiveRegion="polite" style={styles.bottomError} themeColor="danger">
        {visibleError}
      </ThemedText>
    ) : null}
    <PrimaryButton
      disabled={documentsBusy || requiredContextUnavailable || (destination === 'group' && groupQuery.isLoading) || (isEditing && expenseQuery.isLoading)}
      label={isEditing ? 'Save changes' : 'Add expense'}
      loadingLabel="Saving expense…"
      loading={mutation.isPending}
      onPress={submit}
    />
  </View>;

  return (
    <ThemedView style={styles.screen}>
      <SafeAreaView edges={['top']} style={styles.safeArea}>
        <View style={styles.header}>
          <HeaderAction accessibilityRole="button" style={styles.headerTouchTarget} onPress={() => router.back()}>
            <ThemedText style={styles.headerAction} themeColor="textSecondary">Cancel</ThemedText>
          </HeaderAction>
          {!accessibilityText ? heading : null}
          {!accessibilityText ? <View style={styles.headerSpacer} /> : null}
        </View>
        <KeyboardSafeView
          modal
          style={styles.flex}>
          <ScrollView
            contentContainerStyle={styles.content}
            keyboardShouldPersistTaps="handled" keyboardDismissMode={accessibilityText ? 'none' : 'on-drag'}
            showsVerticalScrollIndicator={false}>
            {accessibilityText ? heading : null}
            {contextError ? <QueryErrorCard title="Expense details couldn’t load" error={contextError} onRetry={() => void retryContext()} retrying={groupQuery.isFetching || expenseQuery.isFetching || placeholdersQuery.isFetching || friendsQuery.isFetching} /> : null}
            {draftRequiresDecision && savedDraft ? (
              <ThemedView type="backgroundSelected" style={styles.draftCard}>
                <View style={styles.draftCopy}>
                  <ThemedText style={styles.infoTitle}>Resume saved expense?</ThemedText>
                  <ThemedText style={styles.infoCopy} themeColor="textSecondary">
                    Saved {new Date(savedDraft.savedAt).toLocaleString(undefined, {
                      month: 'short',
                      day: 'numeric',
                      hour: 'numeric',
                      minute: '2-digit',
                    })}
                  </ThemedText>
                </View>
                <View style={styles.draftActions}>
                  <Pressable onPress={discardDraft} style={styles.draftAction}>
                    <ThemedText style={styles.helper} themeColor="textSecondary">Discard</ThemedText>
                  </Pressable>
                  <Pressable onPress={resumeDraft} style={styles.draftAction}>
                    <ThemedText style={styles.helper} themeColor="primary">Resume</ThemedText>
                  </Pressable>
                </View>
              </ThemedView>
            ) : null}
            {duplicateInput ? (
              <ThemedView type="backgroundSelected" style={styles.duplicateCard}>
                <View style={styles.draftCopy}>
                  <ThemedText style={styles.infoTitle}>Possible duplicate</ThemedText>
                  <ThemedText style={styles.infoCopy} themeColor="textSecondary">
                    You already added an expense with the same date, amount, currency, description,
                    payer, and participants.
                  </ThemedText>
                </View>
                <View style={styles.duplicateActions}>
                  <Pressable
                    onPress={() => {
                      setDuplicateInput(null);
                      mutation.reset();
                    }}
                    style={styles.duplicateAction}>
                    <ThemedText style={styles.helper} themeColor="textSecondary">Cancel</ThemedText>
                  </Pressable>
                  <Pressable
                    onPress={() => {
                      const input = duplicateInput;
                      setDuplicateInput(null);
                      mutation.mutate({ ...input, confirmed_duplicate: true });
                    }}
                    style={styles.duplicateAction}>
                    <ThemedText style={styles.helper} themeColor="primary">Add anyway</ThemedText>
                  </Pressable>
                </View>
              </ThemedView>
            ) : null}
            {isEditing && expenseQuery.isLoading ? (
              <ThemedText themeColor="textSecondary">Loading expense…</ThemedText>
            ) : null}
            {!draftRequiresDecision ? <ExpenseDocuments expenseId={isEditing ? expenseId : undefined} documentIds={documentIds}
              onBusyChange={setDocumentsBusy} initialScanId={params.scanId ? Number(params.scanId) : undefined}
              onDocumentsChange={ids => { setDocumentIds(ids); if (ids.length < documentIds.length) setAppliedScanId(null); }} onApply={applyDocumentReview} /> : null}
            {itemSplit ? <View style={{ gap: 8 }}>
              <HeaderAction onPress={() => setShowItemEditor(true)}><ThemedText themeColor="interactive">Review item split · {itemSplit.items.length} items</ThemedText></HeaderAction>
              <HeaderAction onPress={() => { setItemSplit(null); setSplitType('equal'); }}><ThemedText themeColor="interactive">Switch to a normal split</ThemedText></HeaderAction>
            </View> : null}
            {showItemEditor && itemSplit ? <ItemSplitEditor split={itemSplit} participants={participants} total={previewAmount ?? 0} currency={effectiveCurrency}
              claimContext={destination === 'group' && selectedGroupId ? { groupId: selectedGroupId, expenseId: isEditing ? expenseId : undefined, label: description } : undefined}
              onClose={() => setShowItemEditor(false)} onApply={(split, amounts) => {
                setItemSplit(split); setSplitType('exact');
                setParticipantOverrides(participants.map(person => ({ ...person, selected: person.selected || amounts[person.key] > 0,
                  value: minorAmountInput(amounts[person.key], effectiveCurrency) })));
              }} /> : null}
            <View style={styles.moneySection}>
              <ThemedText style={styles.moneyLabel} themeColor="textSecondary">Amount</ThemedText>
              <View style={styles.moneyInputWrap}>
            <CurrencyPicker
              compact
              label="Currency"
              onChange={(value) => {
                setCurrencyTouched(true);
                setCurrency(value);
              }}
              value={effectiveCurrency}
            />
                <TextInput
                  accessibilityLabel="Expense amount"
                  autoFocus={!isEditing}
                  keyboardType="decimal-pad"
                  onChangeText={setAmount}
                  placeholder="0.00"
                  placeholderTextColor={theme.textSecondary}
                  selectionColor={theme.interactive}
                  style={[styles.moneyInput, { color: theme.text }]}
                  value={amount}
                />
              </View>
            </View>
            <FormField
              autoCapitalize="sentences"
              label="What was it for?"
              style={styles.descriptionInput}
              onChangeText={setDescription}
              placeholder="Dinner, taxi, groceries…"
              returnKeyType="done"
              value={description}
            />

            <ExpenseGroupPicker visible={showDestinationPicker} selectedId={selectedGroupId} onClose={() => setShowDestinationPicker(false)} onSelect={id => selectDestination('group', id)} />
            <View>
            <ExpenseOptionRow label="Date" value={occurredOn === dateInputValue(new Date()) ? 'Today' : new Date(`${occurredOn}T12:00:00`).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })} icon={{ ios: 'calendar', android: 'calendar_month', web: 'calendar_month' }} onPress={() => setShowDateEditor(true)} />
            <ExpenseEditorSheet title="Expense date" visible={showDateEditor} onClose={() => setShowDateEditor(false)}>
              <View style={{ flexDirection: 'row', gap: 24 }}><LendingAction label="Today" onPress={() => { setOccurredOn(dateInputValue(new Date())); setShowDateEditor(false); }} /><LendingAction label="Yesterday" onPress={() => { const yesterday = new Date(); yesterday.setDate(yesterday.getDate() - 1); setOccurredOn(dateInputValue(yesterday)); setShowDateEditor(false); }} /></View>
              <NativeDateField label="Date" value={occurredOn} onChange={setOccurredOn} initiallyOpen />
            </ExpenseEditorSheet>
            <ExpenseOptionRow label="Category" value={category || 'Choose category'} icon={{ ios: 'tag', android: 'sell', web: 'sell' }} onPress={() => setShowCategoryPicker(true)} />
            <ExpenseCategoryPicker visible={showCategoryPicker} value={category} onChange={setCategory} onClose={() => setShowCategoryPicker(false)} />
            </View>

            {destination === 'direct' ? (
              <>
                <SectionLabel label="With" />
                {placeholdersQuery.isLoading || friendsQuery.isLoading ? (
                  <ThemedText themeColor="textSecondary">Loading people…</ThemedText>
                ) : null}
                <View style={styles.chipWrap}>
                  {friends.map((friendship) => (
                    <ChoiceChip
                      active={selectedFriendId === friendship.friend.id}
                      key={`friend:${friendship.friend.id}`}
                      label={friendship.friend.name}
                      onPress={() => selectFriend(friendship.friend.id)}
                    />
                  ))}
                  {placeholders.map((placeholder) => (
                    <ChoiceChip
                      active={selectedPlaceholderId === placeholder.id}
                      key={placeholder.id}
                      label={placeholder.name}
                      onPress={() => selectPlaceholder(placeholder.id)}
                    />
                  ))}
                  <ChoiceChip
                    active={showGuestForm}
                    label="+ Add someone"
                    onPress={() => setShowGuestForm((visible) => !visible)}
                  />
                </View>
                {!placeholdersQuery.isLoading && !friendsQuery.isLoading && friends.length === 0 && placeholders.length === 0 && !showGuestForm ? (
                  <ThemedText style={styles.helper} themeColor="textSecondary">
                    Add a friend from Profile, or create a placeholder for someone who does not have an account yet.
                  </ThemedText>
                ) : null}
                <Modal
                  animationType={reduceMotion ? "none" : "slide"}
                  onRequestClose={() => setShowGuestForm(false)}
                  presentationStyle="pageSheet"
                  visible={showGuestForm}>
                  <ThemedView style={styles.guestModal}>
                    <SafeAreaView style={styles.guestModalSafeArea}>
                      <View style={styles.guestModalHeader}>
                        <Pressable onPress={() => setShowGuestForm(false)} style={styles.headerTouchTarget}>
                          <ThemedText themeColor="interactive">Cancel</ThemedText>
                        </Pressable>
                        <ThemedText style={styles.headerTitle}>Add someone</ThemedText>
                        <View style={styles.headerSpacer} />
                      </View>
                      <KeyboardSafeView style={styles.flex}>
                        <ScrollView contentContainerStyle={styles.guestCard} keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag">
                          <ThemedText style={styles.infoCopy} themeColor="textSecondary">
                            Add their contact so they can claim this expense history later.
                          </ThemedText>
                          <FormField
                            autoCapitalize="words"
                            autoFocus
                            label="Name"
                            onChangeText={setGuestName}
                            placeholder="Sarah"
                            value={guestName}
                          />
                          <View style={styles.segmentRow}>
                            <ChoiceChip
                              active={guestContactType === 'email'}
                              label="Email"
                              onPress={() => setGuestContactType('email')}
                            />
                            <ChoiceChip
                              active={guestContactType === 'phone'}
                              label="Phone"
                              onPress={() => setGuestContactType('phone')}
                            />
                          </View>
                          <FormField
                            autoCapitalize="none"
                            keyboardType={guestContactType === 'email' ? 'email-address' : 'phone-pad'}
                            label={guestContactType === 'email' ? 'Email address' : 'Phone number'}
                            onChangeText={setGuestContactValue}
                            placeholder={guestContactType === 'email' ? 'sarah@example.com' : '+960 700-0000'}
                            value={guestContactValue}
                          />
                          {placeholderMutation.error ? (
                            <ThemedText accessibilityLiveRegion="polite" themeColor="danger">
                              {errorMessage(placeholderMutation.error)}
                            </ThemedText>
                          ) : null}
                          <PrimaryButton
                            label="Add person"
                            loading={placeholderMutation.isPending}
                            onPress={saveGuest}
                          />
                        </ScrollView>
                      </KeyboardSafeView>
                    </SafeAreaView>
                  </ThemedView>
                </Modal>
              </>
            ) : null}

            {destinationChosen && destination !== 'personal' ? <>
              <View>
              <ExpenseOptionRow label="Paid by" value={multiplePayers ? `${participants.filter(p => (parseDecimalToInteger(p.paidValue ?? '', previewFractionDigits) ?? 0) > 0).length} people` : effectivePayerKey === `user:${user.id}` ? 'You' : payerName ?? 'Choose payer'} icon={{ ios: 'person', android: 'person', web: 'person' }} onPress={() => setShowPayerEditor(true)} />
              <ExpenseOptionRow label="Split" value={`${splitType === 'equal' ? 'Equally' : splitOptions.find(option => option.value === splitType)?.label} · ${selectedParticipants.length} ${selectedParticipants.length === 1 ? 'person' : 'people'}`} icon={{ ios: 'person.2', android: 'group', web: 'group' }} onPress={() => itemSplit ? setShowItemEditor(true) : setShowSplitEditor(true)} />
              {splitType === 'equal' && previewAllocations.size > 0 ? <ThemedText themeColor="textSecondary" style={styles.helper}>{formatMoney(Math.min(...previewAllocations.values()), previewCurrency)}{Math.max(...previewAllocations.values()) !== Math.min(...previewAllocations.values()) ? `–${formatMoney(Math.max(...previewAllocations.values()), previewCurrency)}` : ''} per person</ThemedText> : null}
              </View>
              <ExpenseEditorSheet title="Paid by" visible={showPayerEditor} onClose={() => setShowPayerEditor(false)}>
                {formError ? <ThemedText accessibilityLiveRegion="polite" themeColor="danger">{formError}</ThemedText> : null}
                {destination === 'group' && groupQuery.isLoading ? (
                  <ThemedText themeColor="textSecondary">Loading members…</ThemedText>
                ) : null}
                {participants.map(participant => <ExpenseSelectionRow key={participant.key} label={participant.userId === user.id ? 'You' : participant.name} selected={!multiplePayers && effectivePayerKey === participant.key} onPress={() => { setMultiplePayers(false); setPayerKey(participant.key); setShowPayerEditor(false); }} />)}
                <ExpenseSelectionRow label="Multiple people paid" selected={multiplePayers} onPress={() => setMultiplePayers(true)} />
                {multiplePayers ? <View style={styles.participantCard}>
                  <ThemedText themeColor="textSecondary">Enter what each person paid toward the bill.</ThemedText>
                  {participants.map((participant) => <View key={participant.key} style={styles.participantRow}>
                    <View style={[styles.participantCopy, { minHeight: valueInputHeight }]}><ThemedText style={styles.participantName}>{participant.name}</ThemedText></View>
                    <View style={styles.valueWrap}>
                      <TextInput accessibilityLabel={`${participant.name} paid`} keyboardType="decimal-pad" placeholder="0.00" placeholderTextColor={theme.textSecondary}
                        style={[styles.valueInput, { height: valueInputHeight, color: theme.text, borderColor: theme.border }]} value={participant.paidValue ?? ''} onChangeText={(value) => updatePaidValue(participant.key, value)} />
                      {paymentRemainder !== null && paymentRemainder > 0 ? <Pressable accessibilityRole="button" style={styles.headerTouchTarget} onPress={() => updatePaidValue(participant.key, minorAmountInput((parseDecimalToInteger(participant.paidValue || '0', previewFractionDigits) ?? 0) + paymentRemainder, previewCurrency))}>
                        <ThemedText themeColor="interactive">Add remaining</ThemedText>
                      </Pressable> : null}
                    </View>
                  </View>)}
                  <ThemedText accessibilityLiveRegion="polite" themeColor={paymentRemainder !== null && paymentRemainder < 0 ? 'danger' : 'textSecondary'}>
                    {paymentRemainder === null ? 'Enter valid payment amounts' : paymentRemainder === 0 ? 'Payments match the total' : `${formatMoney(Math.abs(paymentRemainder), previewCurrency)} ${paymentRemainder < 0 ? 'over the total' : 'still to record'}`}
                  </ThemedText>
                </View> : null}

              </ExpenseEditorSheet>
              <ExpenseEditorSheet title="Split expense" visible={showSplitEditor} onClose={() => setShowSplitEditor(false)}>
                {formError ? <ThemedText accessibilityLiveRegion="polite" themeColor="danger">{formError}</ThemedText> : null}
                <SectionLabel label="Who is this expense for?" />
                <ThemedText themeColor="textSecondary">Uncheck anyone who does not owe a share, including yourself.</ThemedText>
                <ExpenseOptionRow label="Split method" value={splitOptions.find(option => option.value === splitType)!.label} onPress={() => setShowSplitMethods(value => !value)} expanded={showSplitMethods} />
                {showSplitMethods ? splitOptions.map(option => <ExpenseSelectionRow key={option.value} label={option.label} selected={splitType === option.value} onPress={() => { setItemSplit(null); setSplitType(option.value); setParticipantOverrides((current) => (current ?? participants).map(item => ({ ...item, value: '' }))); setShowSplitMethods(false); }} />) : null}
                {splitType === 'exact' || splitType === 'percentage' ? <View style={{ gap: 8 }}>
                  <ThemedText accessibilityLiveRegion="polite" themeColor={splitRemainder !== null && splitRemainder < 0 ? 'danger' : 'textSecondary'}>
                    {splitRemainder === null ? 'Enter valid amounts for the split' : splitRemainder === 0 ? 'All assigned' : `${splitType === 'percentage' ? `${Math.abs(splitRemainder) / 100}%` : formatMoney(Math.abs(splitRemainder), previewCurrency)} ${splitRemainder < 0 ? 'over the total' : 'remaining to assign'}`}
                  </ThemedText>
                  {splitRemainder !== null && splitRemainder >= 0 && selectedParticipants.some((p) => !p.value.trim()) ? <Pressable accessibilityRole="button" style={styles.headerTouchTarget} onPress={fillRemainingSplits}>
                    <ThemedText themeColor="interactive">Fill unassigned</ThemedText>
                  </Pressable> : null}
                </View> : null}
                <ThemedView type="backgroundElement" style={styles.participantCard}>
                  {participants.map((participant, index) => (
                    <View key={participant.key}>
                      {index > 0 ? <View style={[styles.divider, { backgroundColor: theme.border }]} /> : null}
                      <View style={styles.participantRow}>
                        <View style={[styles.checkboxSlot, { minHeight: valueInputHeight }]}>
                          <Pressable
                            accessibilityLabel={`Include ${participant.name}`}
                            hitSlop={12}
                            accessibilityRole="checkbox"
                            accessibilityState={{ checked: participant.selected }}
                            onPress={() => toggleParticipant(participant.key)}
                            style={[
                              styles.checkbox,
                              { borderColor: participant.selected ? theme.primary : theme.border },
                              participant.selected && { backgroundColor: theme.primary },
                            ]}>
                            {participant.selected ? <ThemedText style={styles.check}>✓</ThemedText> : null}
                          </Pressable>
                        </View>
                        <View style={[styles.participantCopy, { minHeight: valueInputHeight }]}>
                          <ThemedText style={styles.participantName}>{participant.name}</ThemedText>
                          {participant.selected && previewAllocations.has(participant.key) ? (
                            <ThemedText style={styles.previewAmount} themeColor="textSecondary">
                              {formatMoney(previewAllocations.get(participant.key)!, previewCurrency)} owed
                            </ThemedText>
                          ) : null}
                        </View>
                        {participant.selected && splitType !== 'equal' ? (
                          <View style={styles.valueWrap}>
                            <TextInput
                              accessibilityLabel={`${participant.name} ${splitType} split`}
                              keyboardType="decimal-pad"
                              onChangeText={(value) => updateParticipantValue(participant.key, value)}
                              placeholder={splitType === 'percentage' ? '0.00' : splitType === 'shares' ? '1' : '0.00'}
                              placeholderTextColor={theme.textSecondary}
                              selectionColor={theme.primary}
                              style={[
                                styles.valueInput,
                                { height: valueInputHeight, color: theme.text, borderColor: theme.border },
                              ]}
                              value={participant.value}
                            />
                            {(splitType === 'exact' || splitType === 'percentage') && splitRemainder !== null && splitRemainder !== 0 && (parseDecimalToInteger(participant.value || '0', splitType === 'percentage' ? 2 : previewFractionDigits) ?? 0) + splitRemainder >= 0 ? (
                              <Pressable accessibilityRole="button" accessibilityLabel={`Assign remaining to ${participant.name}`} style={styles.headerTouchTarget} onPress={() => {
                                const value = (parseDecimalToInteger(participant.value || '0', splitType === 'percentage' ? 2 : previewFractionDigits) ?? 0) + splitRemainder;
                                updateParticipantValue(participant.key, splitType === 'percentage' ? String(value / 100) : minorAmountInput(value, previewCurrency));
                              }}><ThemedText themeColor="interactive">Remaining</ThemedText></Pressable>
                            ) : null}
                            {splitType === 'percentage' ? (
                              <ThemedText themeColor="textSecondary">%</ThemedText>
                            ) : null}
                          </View>
                        ) : null}
                      </View>
                    </View>
                  ))}
                </ThemedView>
                {roundingName && splitType !== 'exact' ? (
                  <ThemedText style={styles.helper} themeColor="textSecondary">
                    Any rounding difference goes to {roundingName}.
                  </ThemedText>
                ) : null}
              </ExpenseEditorSheet>
            </> : null}

            <ExpenseOptionRow label="More details" value={recurrenceFrequency ? `Repeats ${recurrenceFrequency}` : 'Repeat expense'} onPress={() => setShowDetails(value => !value)} expanded={showDetails} />
            {showDetails ? (
              <>
                {!isEditing ? <ViewFilter label="Repeat" value={recurrenceFrequency ?? 'none'} options={[{ value: 'none', label: 'One time' }, { value: 'weekly', label: 'Weekly' }, { value: 'monthly', label: 'Monthly' }, { value: 'yearly', label: 'Yearly' }]} onChange={value => { setRecurrenceFrequency(value === 'none' ? null : value); if (value === 'none') setRecurrenceEndsOn(''); }} /> : <ThemedText themeColor="textSecondary">Manage repeat schedules from Profile.</ThemedText>}
                {recurrenceFrequency ? (
                  <>
                    <NativeDateField
                      label="Repeat until (optional)"
                      minimumDate={new Date(occurredOn)}
                      onChange={setRecurrenceEndsOn}
                      optional
                      value={recurrenceEndsOn}
                    />
                    <ThemedText style={styles.helper} themeColor="textSecondary">
                      The first expense is saved now. Future expenses use the conversion rate available on their occurrence date.
                    </ThemedText>
                  </>
                ) : null}
              </>
            ) : null}
                {rateNeeded ? (
                  <>
                    <FormField
                      keyboardType="decimal-pad"
                      label={`Rate · 1 ${effectiveCurrency.trim().toUpperCase()} in ${reportingCurrency} (optional)`}
                      onChangeText={(value) => {
                        setExpenseRate(value);
                        if (isEditing && value.trim()) setRecalculateRate(true);
                      }}
                      placeholder={isEditing ? 'Keep captured rate' : 'Use saved/default rate'}
                      value={expenseRate}
                    />
                    {isEditing ? (
                      <ChoiceChip
                        active={recalculateRate}
                        label="Recalculate conversion rate"
                        onPress={() => setRecalculateRate((current) => !current)}
                      />
                    ) : null}
                  </>
                ) : null}


            {accessibilityText ? saveAction : null}
          </ScrollView>
          {!accessibilityText ? <PlatformMaterial glassStyle="regular" style={[styles.bottomBar, { paddingBottom: Math.max(insets.bottom, 12) }]}>
            {saveAction}
          </PlatformMaterial> : null}
        </KeyboardSafeView>
      </SafeAreaView>
    </ThemedView>
  );
}

function SectionLabel({ label }: { label: string }) {
  return <ThemedText style={styles.sectionLabel}>{label}</ThemedText>;
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  safeArea: { flex: 1 },
  flex: { flex: 1 },
  header: {
    minHeight: 60,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: Spacing.four,
  },
  headerAction: { fontSize: 14, fontWeight: '600' },
  headerTitle: { fontSize: 17, lineHeight: 24, fontWeight: '600' },
  headerSpacer: { width: 48 },
  headerTouchTarget: { minWidth: 48, minHeight: 48, justifyContent: 'center' },
  content: { padding: Spacing.four, paddingBottom: 24, gap: 20 },
  sectionLabel: { fontSize: 14, lineHeight: 20, fontWeight: '600', marginTop: 4 },
  moneySection: { gap: 7 },
  moneyLabel: { fontSize: 13, lineHeight: 18, fontWeight: '600' },
  moneyInputWrap: {
    minHeight: 82,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
  },
  descriptionInput: { fontSize: 17 },
  moneyCurrency: { fontSize: 15, lineHeight: 20, fontWeight: '600' },
  moneyInput: { flex: 1, fontSize: 42, lineHeight: 54, minWidth: 0, fontVariant: ['tabular-nums'], fontWeight: '500', letterSpacing: -1.2 },
  disclosure: {
    minHeight: 64,
    borderRadius: Radius.card,
    paddingHorizontal: 16,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
  },
  disclosureTitle: { fontSize: 14, lineHeight: 20, fontWeight: '600' },
  disclosureCopy: { fontSize: 12, lineHeight: 17 },
  disclosureChevron: { fontSize: 23, lineHeight: 27, fontWeight: '600' },
  splitSummary: {
    minHeight: 74,
    borderWidth: 0,
    borderRadius: Radius.card,
    padding: 18,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 13,
  },
  splitSummaryCopy: { flex: 1, gap: 2 },
  splitSummaryEyebrow: { fontSize: 13, lineHeight: 19, fontWeight: '500' },
  splitSummaryValue: { fontSize: 14, lineHeight: 20, fontWeight: '600' },
  splitSummaryDivider: { width: StyleSheet.hairlineWidth, height: 36 },
  summaryChevron: { fontSize: 25, lineHeight: 28 },
  chipRow: { flexDirection: 'row', gap: 8, paddingEnd: 8 },
  chipWrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  segmentRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  chip: { maxWidth: '100%', minHeight: 48, borderWidth: 1, borderRadius: Radius.pill, paddingHorizontal: 15, paddingVertical: 10, alignItems: 'center', justifyContent: 'center' },
  chipLabel: { flexShrink: 1, fontSize: 13, fontWeight: '600' },
  participantCard: { borderRadius: Radius.card, paddingHorizontal: 15 },
  participantRow: { minHeight: 72, paddingVertical: 12, flexDirection: 'row', alignItems: 'flex-start', gap: 11 },
  participantCopy: { flex: 1, minWidth: 0, justifyContent: 'center', gap: 1 },
  participantName: { fontSize: 14, fontWeight: '600' },
  previewAmount: { fontSize: 13, lineHeight: 19 },
  checkboxSlot: { width: 24, justifyContent: 'center' },
  checkbox: { width: 24, height: 24, borderRadius: 8, borderWidth: 1.5, alignItems: 'center', justifyContent: 'center' },
  check: { color: '#061A14', fontSize: 14, fontWeight: '600' },
  divider: { height: StyleSheet.hairlineWidth },
  valueWrap: { alignItems: 'flex-end', gap: 4 },
  valueInput: { width: 96, fontSize: 16, minHeight: 48, paddingVertical: 0, textAlignVertical: 'center', borderWidth: 1, borderRadius: 12, paddingHorizontal: 10, textAlign: 'right' },
  infoCard: { borderRadius: 16, padding: 16, gap: 3 },
  guestModal: { flex: 1 },
  guestModalSafeArea: { flex: 1 },
  guestModalHeader: {
    minHeight: 60,
    paddingHorizontal: Spacing.four,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  guestCard: { padding: Spacing.four, paddingBottom: 80, gap: 14 },
  infoTitle: { fontWeight: '600' },
  infoCopy: { fontSize: 13, lineHeight: 19 },
  helper: { fontSize: 13, lineHeight: 19 },
  draftCard: { borderRadius: 16, padding: 15, flexDirection: 'row', alignItems: 'center', gap: 12 },
  draftCopy: { flex: 1, gap: 2 },
  draftActions: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  draftAction: { minHeight: 48, justifyContent: 'center', paddingHorizontal: 9 },
  duplicateCard: { borderRadius: 16, padding: 15, gap: 12 },
  duplicateActions: { flexDirection: 'row', justifyContent: 'flex-end', alignItems: 'center', gap: 4 },
  duplicateAction: { minHeight: 48, justifyContent: 'center', paddingHorizontal: 9 },
  bottomBar: {
    borderRadius: 0,
    paddingHorizontal: Spacing.four,
    paddingTop: 10,
    paddingBottom: 12,
    gap: 8,
  },
  bottomError: { fontSize: 12, lineHeight: 17, textAlign: 'center' },
});
