<?php

namespace App\Console\Commands;

use App\Models\ExpenseDocument;
use Illuminate\Console\Command;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Storage;

class PurgeDraftDocuments extends Command
{
    protected $signature = 'documents:purge-drafts';

    protected $description = 'Remove expired private draft documents and old quota buckets';

    public function handle(): int
    {
        ExpenseDocument::whereNull('expense_id')->where('created_at', '<=', now()->subHours(48))->chunkById(100, function ($documents): void {
            foreach ($documents as $document) {
                DB::transaction(function () use ($document): void {
                    $document = ExpenseDocument::whereKey($document->id)->lockForUpdate()->first();
                    if (! $document || $document->expense_id !== null || $document->created_at->gt(now()->subHours(48))) {
                        return;
                    }
                    $disk = Storage::disk(config('filesystems.receipts_disk'));
                    if (! $disk->exists($document->path) || $disk->delete($document->path)) {
                        $document->delete();
                    }
                }, 3);
            }
        });
        DB::table('document_scan_quotas')->where('expires_at', '<', now()->subDays(2))->delete();

        return self::SUCCESS;
    }
}
