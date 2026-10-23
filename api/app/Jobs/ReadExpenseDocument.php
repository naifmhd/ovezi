<?php

namespace App\Jobs;

use App\Exceptions\DocumentScanProblem;
use App\Models\DocumentScan;
use App\Services\DocumentExtraction;
use App\Services\DocumentPreparation;
use Illuminate\Contracts\Queue\ShouldQueue;
use Illuminate\Foundation\Queue\Queueable;
use Illuminate\Queue\Middleware\WithoutOverlapping;
use Illuminate\Support\Facades\Gate;

class ReadExpenseDocument implements ShouldQueue
{
    use Queueable;

    public int $tries = 2;

    public int $timeout = 180;

    public function __construct(public int $scanId) {}

    public function middleware(): array
    {
        return [(new WithoutOverlapping('document-scan:'.$this->scanId))->releaseAfter(30)->expireAfter(240)];
    }

    public function handle(DocumentPreparation $preparation, DocumentExtraction $extraction): void
    {
        $scan = DocumentScan::with(['document.expense', 'user'])->find($this->scanId);
        if (! $scan || ! $scan->document || ! $scan->user || in_array($scan->status, ['ready', 'applied'], true)) {
            return;
        }
        if ($scan->retry_at?->isFuture()) {
            return;
        }
        try {
            $document = $scan->document;
            $allowed = $document->expense_id === null ? $document->user_id === $scan->user_id && $document->created_at->gt(now()->subHours(48))
                : $document->expense && Gate::forUser($scan->user)->allows('update', $document->expense);
            if (! $allowed) {
                throw new DocumentScanProblem('access', 'You no longer have permission to scan this document.');
            }
            if (! config('document_scanning.enabled') || ! config('document_scanning.ocr_key') || ! config('document_scanning.groq_key')) {
                throw new DocumentScanProblem('configuration', 'Scanning is not configured yet. Documents and manual entry remain available.');
            }
            $scan->update(['status' => 'processing', 'error_code' => null, 'error_message' => null, 'retry_at' => null]);
            if ($scan->ocr_data === null) {
                $prepared = $preparation->prepare($document, $scan->first_page, $scan->last_page);
                $document->update(['page_count' => $prepared['pages']]);
                $scan->update(['ocr_data' => $extraction->ocr($prepared, $scan->first_page, $scan->last_page - $scan->first_page + 1)]);
            }
            $result = $extraction->structure($scan);
            // A removed document or changed record must not receive an orphaned scan result.
            $scan->refresh();
            $scan->update(['status' => 'ready', 'result' => $result]);
        } catch (DocumentScanProblem $problem) {
            DocumentScan::whereKey($this->scanId)->update([
                'status' => $problem->retryAfter > 0 ? 'waiting' : 'failed', 'error_code' => $problem->kind,
                'error_message' => $problem->getMessage(), 'retry_at' => $problem->retryAfter > 0 ? now()->addSeconds($problem->retryAfter) : null,
            ]);
        } catch (\Throwable) {
            DocumentScan::whereKey($this->scanId)->update(['status' => 'failed', 'error_code' => 'service', 'error_message' => 'The document could not be read. It is still attached; retry or continue manually.']);
        }
    }

    public function failed(?\Throwable $exception): void
    {
        DocumentScan::whereKey($this->scanId)->whereNotIn('status', ['ready', 'applied'])->update([
            'status' => 'failed', 'error_code' => 'timeout', 'error_message' => 'Reading timed out. Your document is saved; retry or continue manually.',
        ]);
    }
}
