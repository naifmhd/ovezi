<?php

namespace App\Http\Controllers\Api\V1;

use App\Http\Controllers\Controller;
use App\Jobs\ReadExpenseDocument;
use App\Models\DocumentScan;
use App\Models\Expense;
use App\Models\ExpenseDocument;
use App\Models\User;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;

class DocumentScanController extends Controller
{
    public function store(Request $request, ExpenseDocument $document, ExpenseDocumentController $documents): JsonResponse
    {
        $documents->authorizeDocument($request, $document, 'update');
        $data = $request->validate(['consent' => ['required', 'accepted'], 'first_page' => ['required', 'integer', 'min:1', 'max:1000'],
            'last_page' => ['required', 'integer', 'gte:first_page', 'max:1000']]);
        abort_if($data['last_page'] - $data['first_page'] >= 3, 422, 'Choose up to three pages per scan.');
        abort_unless(config('document_scanning.enabled') && config('document_scanning.ocr_key') && config('document_scanning.groq_key'), 503,
            'Scanning is not configured yet. You can still attach documents and enter expenses manually.');
        $shouldDispatch = false;
        $scan = DB::transaction(function () use ($request, $document, $data, $documents, &$shouldDispatch) {
            $shouldDispatch = false;
            User::whereKey($request->user()->id)->lockForUpdate()->firstOrFail();
            $document->refresh()->unsetRelation('expense');
            if ($document->expense_id) {
                $document->setRelation('expense', Expense::whereKey($document->expense_id)->lockForUpdate()->firstOrFail());
            }
            $documents->authorizeDocument($request, $document, 'update');
            $current = $document->scans()->where('user_id', $request->user()->id)->where('first_page', $data['first_page'])->where('last_page', $data['last_page'])->latest('id')->lockForUpdate()->first();
            if ($current && ($current->status === 'applied' || ($current->status === 'ready' && $current->expense_version !== $document->expense?->lock_version))) {
                // The unchanged document can be reviewed again against the current expense.
                return $document->scans()->create(['user_id' => $request->user()->id, 'first_page' => $data['first_page'],
                    'last_page' => $data['last_page'], 'expense_version' => $document->expense?->lock_version,
                    'status' => 'ready', 'ocr_data' => $current->ocr_data, 'result' => $current->result]);
            }
            if ($current && in_array($current->status, ['queued', 'processing', 'ready'], true)) {
                if ($current->status === 'ready' || $current->updated_at->gt(now()->subMinutes(4))) {
                    return $current;
                }
            }
            if ($current?->retry_at?->isFuture()) {
                abort(429, 'Free scan capacity is currently full. Retry after '.$current->retry_at->toIso8601String());
            }
            $used = DocumentScan::where('user_id', $request->user()->id)->where('created_at', '>=', now()->startOfMonth())
                ->whereIn('status', ['queued', 'processing', 'ready', 'applied'])->get()->sum(fn ($scan) => $scan->last_page - $scan->first_page + 1);
            abort_if($used + $data['last_page'] - $data['first_page'] + 1 > config('document_scanning.user_monthly_pages'), 429,
                'Your monthly free scan allowance is used. You can still attach documents and enter details manually.');
            if ($current && ! in_array($current->status, ['ready', 'applied'], true)) {
                $shouldDispatch = true;
                $current->update(['expense_version' => $document->expense?->lock_version, 'status' => 'queued', 'error_code' => null, 'error_message' => null, 'retry_at' => null]);

                return $current;
            }

            $shouldDispatch = true;

            return $document->scans()->create(['user_id' => $request->user()->id, 'first_page' => $data['first_page'], 'last_page' => $data['last_page'],
                'expense_version' => $document->expense?->lock_version]);
        }, 3);
        if ($shouldDispatch) {
            ReadExpenseDocument::dispatch($scan->id)->afterCommit();
        }

        return response()->json(['data' => $scan->fresh()->only(['id', 'status', 'error_message', 'retry_at'])], 202);
    }

    public function show(Request $request, DocumentScan $scan, ExpenseDocumentController $documents): JsonResponse
    {
        abort_unless($scan->user_id === $request->user()->id && $scan->document, 404);
        $documents->authorizeDocument($request, $scan->document, 'update');

        return response()->json(['data' => $scan->only(['id', 'expense_document_id', 'status', 'result', 'error_message', 'retry_at', 'first_page', 'last_page', 'applied_at'])]);
    }
}
