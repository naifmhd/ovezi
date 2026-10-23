<?php

namespace App\Http\Resources\Api\V1;

use Illuminate\Http\Request;
use Illuminate\Http\Resources\Json\JsonResource;

class ReceiptClaimSessionResource extends JsonResource
{
    public function toArray(Request $request): array
    {
        return [
            'id' => $this->id, 'group_id' => $this->group_id, 'expense_id' => $this->expense_id,
            ...$this->snapshot,
            'status' => $this->closed_at ? 'closed' : ($this->expires_at->isPast() ? 'expired' : 'open'),
            'revision' => $this->revision, 'expires_at' => $this->expires_at->toIso8601String(),
            'url' => route('receipt-claims.show', ['token' => $this->token]),
            'item_split' => $this->item_split,
            'participants' => array_map(fn (array $person): array => ['id' => $person['id'], 'key' => $person['key'], 'name' => $person['name'], 'joined' => $person['credential_hash'] !== null, 'submitted' => $person['submitted']], $this->participants),
        ];
    }
}
