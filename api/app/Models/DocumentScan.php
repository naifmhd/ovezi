<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Attributes\Fillable;
use Illuminate\Database\Eloquent\Factories\HasFactory;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;

#[Fillable(['expense_document_id', 'user_id', 'status', 'first_page', 'last_page', 'expense_version', 'ocr_data', 'result', 'error_code', 'error_message', 'retry_at', 'input_tokens', 'output_tokens', 'applied_at'])]
class DocumentScan extends Model
{
    use HasFactory;

    public function document(): BelongsTo
    {
        return $this->belongsTo(ExpenseDocument::class, 'expense_document_id');
    }

    public function user(): BelongsTo
    {
        return $this->belongsTo(User::class);
    }

    protected function casts(): array
    {
        return ['ocr_data' => 'encrypted:array', 'result' => 'encrypted:array', 'retry_at' => 'datetime', 'applied_at' => 'datetime'];
    }
}
