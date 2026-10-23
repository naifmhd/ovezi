import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';

import { draftStorage } from '@/lib/draft-storage';
import type { ExpenseType, RecurrenceFrequency, SplitType } from '@/types/api';

export type ExpenseDraftParticipant = {
  key: string;
  name: string;
  userId?: number;
  placeholderId?: number;
  selected: boolean;
  value: string;
  paidValue?: string;
};

export type ExpenseDraft = {
  documentIds?: number[];
  appliedScanId?: number | null;
  paymentConfirmed?: boolean;
  itemSplit?: import('@/lib/expense-documents-api').ItemSplit | null;
  userId: number;
  destination: ExpenseType;
  destinationChosen?: boolean;
  selectedGroupId: number | null;
  selectedPlaceholderId: number | null;
  selectedFriendId: number | null;
  description: string;
  amount: string;
  currency: string;
  category: string;
  occurredOn: string;
  splitType: SplitType;
  participants: ExpenseDraftParticipant[] | null;
  payerKey: string;
  multiplePayers?: boolean;
  expenseRate: string;
  recalculateRate: boolean;
  recurrenceFrequency: RecurrenceFrequency | null;
  recurrenceEndsOn: string;
  savedAt: string;
};

type ExpenseDraftState = {
  draft: ExpenseDraft | null;
  hydrated: boolean;
  saveDraft: (draft: ExpenseDraft) => void;
  clearDraft: () => void;
  markHydrated: () => void;
};

export const useExpenseDraftStore = create<ExpenseDraftState>()(
  persist(
    (set) => ({
      draft: null,
      hydrated: false,
      saveDraft: (draft) => set({ draft }),
      clearDraft: () => set({ draft: null }),
      markHydrated: () => set({ hydrated: true }),
    }),
    {
      name: 'expense-draft',
      storage: createJSONStorage(() => draftStorage),
      partialize: (state) => ({ draft: state.draft }),
      onRehydrateStorage: () => (state) => state?.markHydrated(),
    },
  ),
);
