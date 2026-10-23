<?php

namespace App\Services;

use App\SplitType;
use Illuminate\Support\Facades\Validator;
use Illuminate\Validation\Rule;
use Illuminate\Validation\ValidationException;

class ItemSplitCalculator
{
    public function __construct(private SplitCalculator $splits) {}

    /** @return array<string, int> */
    public function calculate(array $input, int $total, array $participantKeys): array
    {
        Validator::make($input, [
            'items' => ['required', 'array', 'min:1', 'max:100'],
            'items.*.label' => ['required', 'string', 'max:255'],
            'items.*.quantity' => ['nullable', 'string', 'max:30'],
            'items.*.amount_minor' => ['required', 'integer', 'min:1', 'max:1000000000000'],
            'items.*.weights' => ['required', 'array', 'min:1'],
            'items.*.weights.*.key' => ['required', 'string', Rule::in($participantKeys)],
            'items.*.weights.*.weight' => ['required', 'integer', 'min:1', 'max:1000000'],
            'adjustments' => ['present', 'array', 'max:20'],
            'adjustments.*.label' => ['required', 'string', 'max:100'],
            'adjustments.*.amount_minor' => ['required', 'integer', 'between:-1000000000000,1000000000000'],
            'adjustment_split' => ['required', Rule::in(['proportional', 'equal'])],
        ])->validate();
        $amounts = array_fill_keys($participantKeys, 0);
        $itemTotal = 0;
        foreach ($input['items'] as $item) {
            $keys = array_column($item['weights'], 'key');
            if (count(array_unique($keys)) !== count($keys)) {
                throw ValidationException::withMessages(['item_split' => 'Select each person only once per item.']);
            }
            $weights = array_column($item['weights'], 'weight', 'key');
            $allocation = $this->splits->calculate($item['amount_minor'], SplitType::Shares, $weights, array_key_first($weights));
            foreach ($allocation as $key => $amount) {
                $amounts[$key] += $amount;
            }
            $itemTotal += $item['amount_minor'];
        }
        $adjustmentTotal = array_sum(array_column($input['adjustments'], 'amount_minor'));
        if ($itemTotal + $adjustmentTotal !== $total) {
            throw ValidationException::withMessages(['item_split' => 'Items and adjustments must match the expense total exactly.']);
        }
        $weights = $input['adjustment_split'] === 'equal'
            ? array_fill_keys(array_keys(array_filter($amounts, fn (int $amount) => $amount > 0)), 1)
            : array_filter($amounts, fn (int $amount) => $amount > 0);
        if ($adjustmentTotal !== 0) {
            $adjustments = $this->splits->calculate(abs($adjustmentTotal), SplitType::Shares, $weights, array_key_first($weights));
            foreach ($adjustments as $key => $amount) {
                $amounts[$key] += $adjustmentTotal < 0 ? -$amount : $amount;
            }
        }
        if (min($amounts) < 0) {
            throw ValidationException::withMessages(['item_split' => 'A discount cannot make a person’s share negative.']);
        }

        return $amounts;
    }
}
