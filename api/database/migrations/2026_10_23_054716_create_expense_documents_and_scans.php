<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    public function up(): void
    {
        Schema::table('expenses', function (Blueprint $table): void {
            $table->unsignedInteger('lock_version')->default(1);
            $table->json('item_split')->nullable();
        });
        Schema::create('expense_documents', function (Blueprint $table): void {
            $table->id();
            $table->foreignId('expense_id')->nullable()->constrained()->cascadeOnDelete();
            $table->foreignId('user_id')->nullable()->constrained()->nullOnDelete();
            $table->string('path');
            $table->string('filename');
            $table->string('mime_type', 100);
            $table->unsignedBigInteger('bytes')->default(0);
            $table->string('sha256', 64);
            $table->uuid('upload_key')->nullable();
            $table->unsignedInteger('page_count')->nullable();
            $table->timestamps();
            $table->index(['user_id', 'expense_id', 'created_at']);
            $table->unique(['user_id', 'upload_key']);
        });
        Schema::create('document_scans', function (Blueprint $table): void {
            $table->id();
            $table->foreignId('expense_document_id')->constrained()->cascadeOnDelete();
            $table->foreignId('user_id')->nullable()->constrained()->nullOnDelete();
            $table->string('status', 20)->default('queued');
            $table->unsignedInteger('first_page')->default(1);
            $table->unsignedInteger('last_page')->default(1);
            $table->unsignedInteger('expense_version')->nullable();
            $table->longText('ocr_data')->nullable();
            $table->longText('result')->nullable();
            $table->string('error_code')->nullable();
            $table->string('error_message')->nullable();
            $table->timestamp('retry_at')->nullable();
            $table->unsignedInteger('input_tokens')->default(0);
            $table->unsignedInteger('output_tokens')->default(0);
            $table->timestamp('applied_at')->nullable();
            $table->timestamps();
            $table->index(['user_id', 'created_at', 'status']);
        });
        Schema::create('document_scan_quotas', function (Blueprint $table): void {
            $table->string('bucket')->primary();
            $table->unsignedBigInteger('used')->default(0);
            $table->timestamp('expires_at')->index();
        });
        DB::table('expenses')->whereNotNull('receipt_image_path')->orderBy('id')->chunkById(100, function ($expenses): void {
            foreach ($expenses as $expense) {
                DB::table('expense_documents')->insert([
                    'expense_id' => $expense->id, 'user_id' => $expense->created_by,
                    'path' => $expense->receipt_image_path, 'filename' => basename($expense->receipt_image_path),
                    'mime_type' => match (strtolower(pathinfo($expense->receipt_image_path, PATHINFO_EXTENSION))) {
                        'png' => 'image/png', 'heic' => 'image/heic', 'heif' => 'image/heif', default => 'image/jpeg',
                    }, 'sha256' => hash('sha256', $expense->receipt_image_path),
                    'created_at' => $expense->created_at, 'updated_at' => $expense->updated_at,
                ]);
            }
        });
    }

    public function down(): void
    {
        Schema::dropIfExists('document_scan_quotas');
        Schema::dropIfExists('document_scans');
        Schema::dropIfExists('expense_documents');
        Schema::table('expenses', fn (Blueprint $table) => $table->dropColumn(['lock_version', 'item_split']));
    }
};
