<?php

namespace App\Services;

use App\ExpenseType;
use App\Models\DocumentScan;
use App\Models\Expense;
use App\Models\ExpenseDocument;
use App\Models\User;
use App\SplitType;
use Illuminate\Support\Facades\Gate;
use Illuminate\Validation\ValidationException;

class ExpenseDocuments
{
    public function prepare(User $actor, ?Expense $expense, array $data): array
    {
        if ($expense) {
            Gate::forUser($actor)->authorize('update', $expense);
            if (isset($data['expected_version']) && (int) $data['expected_version'] !== $expense->lock_version) {
                abort(409, 'This expense changed while you were editing. Reload and review it again.');
            }
            if ($expense->item_split !== null && ! array_key_exists('item_split', $data)) {
                throw ValidationException::withMessages(['item_split' => 'Update Ovezi to edit this expense’s item assignments.']);
            }
        }
        $ids = $data['document_ids'] ?? [];
        $documents = ExpenseDocument::whereIn('id', $ids)->orderBy('id')->lockForUpdate()->get();
        if ($documents->count() !== count(array_unique($ids))) {
            $this->invalid();
        }
        foreach ($documents as $document) {
            if ($document->expense_id !== null ? $document->expense_id !== $expense?->id
                : $document->user_id !== $actor->id || $document->created_at->lt(now()->subHours(48))) {
                $this->invalid();
            }
        }
        $existing = $expense ? $expense->documents()->count() : 0;
        if ($existing + $documents->whereNull('expense_id')->count() > config('document_scanning.max_documents')) {
            throw ValidationException::withMessages(['document_ids' => 'An expense can have up to five documents.']);
        }
        if (isset($data['applied_scan_id'])) {
            $scan = DocumentScan::whereKey($data['applied_scan_id'])->lockForUpdate()->first();
            if (! $scan || $scan->user_id !== $actor->id || $scan->status !== 'ready'
                || ! $documents->contains('id', $scan->expense_document_id)) {
                $this->invalid();
            }
            if ($expense && (! isset($data['expected_version']) || ($scan->expense_version !== null && $scan->expense_version !== $expense->lock_version))) {
                abort(409, 'This expense changed after scanning. Reload and review it again.');
            }
            if (! ($data['payment_confirmed'] ?? false)) {
                throw ValidationException::withMessages(['payment_confirmed' => 'Confirm that the payment being recorded has happened.']);
            }
        }
        if (isset($data['item_split'])) {
            if (($data['item_split']['currency_code'] ?? null) !== $data['currency_code']) {
                throw ValidationException::withMessages(['item_split' => 'Review the item amounts again after changing currency.']);
            }
            $personal = ($data['expense_type'] ?? $expense?->expense_type) === ExpenseType::Personal;
            if ($personal || ($data['split_type'] ?? null) !== SplitType::Exact) {
                throw ValidationException::withMessages(['item_split' => 'Item assignments require an exact shared expense split.']);
            }
            $keys = array_map(fn ($p) => isset($p['user_id']) ? 'user:'.$p['user_id'] : 'placeholder:'.$p['placeholder_id'], $data['participants'] ?? []);
            $amounts = app(ItemSplitCalculator::class)->calculate($data['item_split'], $data['amount_minor'], $keys);
            foreach ($data['participants'] as &$participant) {
                $key = isset($participant['user_id']) ? 'user:'.$participant['user_id'] : 'placeholder:'.$participant['placeholder_id'];
                if ((int) ($participant['value'] ?? -1) !== $amounts[$key]) {
                    throw ValidationException::withMessages(['item_split' => 'The item assignments changed. Review each person’s total again.']);
                }
                if ($amounts[$key] > 0 && ! ($participant['included_in_split'] ?? true)) {
                    throw ValidationException::withMessages(['item_split' => 'A person assigned an item must be included in the split.']);
                }
            }
        }

        return $data;
    }

    public function attach(Expense $expense, array $data): void
    {
        ExpenseDocument::whereIn('id', $data['document_ids'] ?? [])->whereNull('expense_id')->update(['expense_id' => $expense->id, 'updated_at' => now()]);
        if (isset($data['applied_scan_id'])) {
            DocumentScan::whereKey($data['applied_scan_id'])->update(['status' => 'applied', 'applied_at' => now()]);
        }
    }

    private function invalid(): never
    {
        throw ValidationException::withMessages(['document_ids' => 'A document or scan is unavailable. Upload it again or reload the expense.']);
    }
}
