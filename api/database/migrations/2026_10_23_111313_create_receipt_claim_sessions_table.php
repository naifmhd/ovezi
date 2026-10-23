<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    public function up(): void
    {
        Schema::create('receipt_claim_sessions', function (Blueprint $table): void {
            $table->uuid('id')->primary();
            $table->foreignId('group_id')->constrained()->cascadeOnDelete();
            $table->foreignId('expense_id')->nullable()->constrained()->cascadeOnDelete();
            $table->foreignId('created_by')->constrained('users')->cascadeOnDelete();
            $table->char('token_hash', 64)->unique();
            $table->text('token');
            $table->char('fingerprint', 64)->index();
            $table->text('snapshot');
            $table->longText('item_split');
            $table->longText('participants');
            $table->unsignedInteger('revision')->default(1);
            $table->timestamp('expires_at')->index();
            $table->timestamp('closed_at')->nullable();
            $table->timestamps();
            $table->index(['created_by', 'group_id']);
        });
    }

    public function down(): void
    {
        Schema::dropIfExists('receipt_claim_sessions');
    }
};
