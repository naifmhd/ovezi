<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Attributes\Fillable;
use Illuminate\Database\Eloquent\Builder;
use Illuminate\Database\Eloquent\Concerns\HasUuids;
use Illuminate\Database\Eloquent\Factories\HasFactory;
use Illuminate\Database\Eloquent\MassPrunable;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;

#[Fillable(['group_id', 'expense_id', 'created_by', 'token_hash', 'token', 'fingerprint', 'snapshot', 'item_split', 'participants', 'revision', 'expires_at', 'closed_at'])]
class ReceiptClaimSession extends Model
{
    use HasFactory, HasUuids, MassPrunable;

    protected $hidden = ['token', 'token_hash', 'snapshot', 'participants', 'item_split'];

    protected function casts(): array
    {
        return ['token' => 'encrypted', 'snapshot' => 'encrypted:array', 'item_split' => 'encrypted:array', 'participants' => 'encrypted:array', 'revision' => 'integer', 'expires_at' => 'datetime', 'closed_at' => 'datetime'];
    }

    public function prunable(): Builder
    {
        return static::where('expires_at', '<=', now()->subDays(7));
    }

    public function group(): BelongsTo
    {
        return $this->belongsTo(Group::class);
    }

    public function expense(): BelongsTo
    {
        return $this->belongsTo(Expense::class);
    }

    public function creator(): BelongsTo
    {
        return $this->belongsTo(User::class, 'created_by');
    }
}
