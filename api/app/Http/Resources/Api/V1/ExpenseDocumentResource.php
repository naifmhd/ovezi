<?php

namespace App\Http\Resources\Api\V1;

use Illuminate\Http\Request;
use Illuminate\Http\Resources\Json\JsonResource;

class ExpenseDocumentResource extends JsonResource
{
    public function toArray(Request $request): array
    {
        return ['id' => $this->id, 'expense_id' => $this->expense_id, 'filename' => $this->filename,
            'duplicate_expense_id' => $this->whenHas('duplicate_expense_id'),
            'mime_type' => $this->mime_type, 'bytes' => $this->bytes, 'page_count' => $this->page_count,
            'url' => route('api.v1.documents.file', $this->id), 'created_at' => $this->created_at,
            'expires_at' => $this->expense_id === null ? $this->created_at->copy()->addHours(48)->toIso8601String() : null,
            'scan' => $this->whenLoaded('scans', fn () => $this->scans->first()?->only(['id', 'status', 'error_message', 'retry_at'])),
        ];
    }
}
