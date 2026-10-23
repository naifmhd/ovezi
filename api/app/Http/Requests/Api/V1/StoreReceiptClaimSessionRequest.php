<?php

namespace App\Http\Requests\Api\V1;

use Illuminate\Foundation\Http\FormRequest;
use Illuminate\Validation\Rule;

class StoreReceiptClaimSessionRequest extends FormRequest
{
    public function authorize(): bool
    {
        return $this->user() !== null;
    }

    public function rules(): array
    {
        return [
            'group_id' => ['required', 'integer', 'min:1'],
            'expense_id' => ['nullable', 'integer', 'min:1'],
            'label' => ['required', 'string', 'max:255'],
            'currency_code' => ['required', 'string', Rule::exists('currencies', 'code')],
            'total_minor' => ['required', 'integer', 'min:1', 'max:1000000000000'],
            'participant_keys' => ['required', 'array', 'min:2', 'max:100'],
            'participant_keys.*' => ['required', 'string', 'distinct', 'max:80'],
            'item_split' => ['required', 'array:currency_code,items,adjustments,adjustment_split'],
            'item_split.currency_code' => ['required', 'same:currency_code'],
            'item_split.items' => ['required', 'array', 'min:1', 'max:100'],
            'item_split.items.*' => ['required', 'array:label,quantity,amount_minor,weights'],
            'item_split.items.*.label' => ['required', 'string', 'max:255'],
            'item_split.items.*.quantity' => ['nullable', 'string', 'max:30'],
            'item_split.items.*.amount_minor' => ['required', 'integer', 'min:1', 'max:1000000000000'],
            'item_split.items.*.weights' => ['present', 'array', 'max:100'],
            'item_split.items.*.weights.*' => ['required', 'array:key,weight'],
            'item_split.items.*.weights.*.key' => ['required', 'string', 'max:80'],
            'item_split.items.*.weights.*.weight' => ['required', 'integer', 'min:1', 'max:1000000'],
            'item_split.adjustments' => ['present', 'array', 'max:20'],
            'item_split.adjustments.*' => ['required', 'array:label,amount_minor'],
            'item_split.adjustments.*.label' => ['required', 'string', 'max:100'],
            'item_split.adjustments.*.amount_minor' => ['required', 'integer', 'between:-1000000000000,1000000000000'],
            'item_split.adjustment_split' => ['required', Rule::in(['proportional', 'equal'])],
        ];
    }
}
