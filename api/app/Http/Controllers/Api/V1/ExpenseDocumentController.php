<?php

namespace App\Http\Controllers\Api\V1;

use App\Events\DomainChanged;
use App\Http\Controllers\Controller;
use App\Http\Resources\Api\V1\ExpenseDocumentResource;
use App\Models\ActivityLog;
use App\Models\Expense;
use App\Models\ExpenseDocument;
use App\Models\User;
use App\Services\RealtimeAudience;
use Illuminate\Http\Request;
use Illuminate\Http\Resources\Json\AnonymousResourceCollection;
use Illuminate\Http\Response;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Gate;
use Illuminate\Support\Facades\Storage;
use Illuminate\Validation\ValidationException;
use Symfony\Component\HttpFoundation\StreamedResponse;

class ExpenseDocumentController extends Controller
{
    public function index(Request $request): AnonymousResourceCollection
    {
        $request->validate(['expense_id' => ['nullable', 'integer', 'min:1']]);
        $expense = $request->filled('expense_id') ? Expense::findOrFail($request->integer('expense_id')) : null;
        if ($expense) {
            Gate::authorize('view', $expense);
        }
        $documents = ExpenseDocument::query()->when($expense, fn ($q) => $q->where('expense_id', $expense->id),
            fn ($q) => $q->where('user_id', $request->user()->id)->whereNull('expense_id')->where('created_at', '>', now()->subHours(48)))
            ->with(['scans' => fn ($q) => $q->where('user_id', $request->user()->id)->latest('id')->limit(1)])
            ->latest('id')->limit(50)->get();

        return ExpenseDocumentResource::collection($documents)->additional(['meta' => [
            'can_scan' => (bool) (config('document_scanning.enabled') && config('document_scanning.ocr_key') && config('document_scanning.groq_key')),
            'max_documents' => config('document_scanning.max_documents'), 'max_scan_pages' => 3,
        ]]);
    }

    public function store(Request $request): ExpenseDocumentResource
    {
        $request->validate(['document' => ['required', 'file', 'mimes:jpg,jpeg,png,heic,heif,pdf', 'max:10240'],
            'expense_id' => ['nullable', 'integer', 'min:1'], 'upload_key' => ['required', 'uuid']]);
        $expense = $request->filled('expense_id') ? Expense::findOrFail($request->integer('expense_id')) : null;
        if ($expense) {
            Gate::authorize('update', $expense);
        }
        $file = $request->file('document');
        $hash = hash_file('sha256', $file->getRealPath());
        $existing = ExpenseDocument::where('user_id', $request->user()->id)->where('upload_key', $request->input('upload_key'))->first();
        if ($existing) {
            abort_unless($existing->sha256 === $hash && $existing->expense_id === $expense?->id, 409, 'This upload key was already used for another document.');

            return new ExpenseDocumentResource($existing);
        }
        $path = $file->store('documents/'.$request->user()->id, config('filesystems.receipts_disk'));
        if (! is_string($path)) {
            abort(503, 'The document could not be stored. Retry the upload.');
        }
        try {
            $document = DB::transaction(function () use ($request, $expense, $file, $path, $hash) {
                User::whereKey($request->user()->id)->lockForUpdate()->firstOrFail();
                if ($expense) {
                    $expense = Expense::whereKey($expense->id)->lockForUpdate()->firstOrFail();
                    Gate::authorize('update', $expense);
                }
                $sameIntent = ExpenseDocument::where('user_id', $request->user()->id)->where('upload_key', $request->input('upload_key'))->first();
                if ($sameIntent) {
                    abort_unless($sameIntent->sha256 === $hash && $sameIntent->expense_id === $expense?->id, 409, 'This upload key was already used for another document.');

                    return $sameIntent;
                }
                $sameFile = ExpenseDocument::where('user_id', $request->user()->id)->where('expense_id', $expense?->id)->where('sha256', $hash)->first();
                if ($sameFile) {
                    return $sameFile;
                }
                $count = $expense ? $expense->documents()->count() : ExpenseDocument::where('user_id', $request->user()->id)->whereNull('expense_id')->count();
                if ($count >= ($expense ? 5 : 20)) {
                    throw ValidationException::withMessages(['document' => 'Remove an unused document before uploading another.']);
                }

                $document = ExpenseDocument::create(['expense_id' => $expense?->id, 'user_id' => $request->user()->id,
                    'path' => $path, 'filename' => mb_substr(basename($file->getClientOriginalName()), 0, 200),
                    'mime_type' => $file->getMimeType(), 'bytes' => $file->getSize(), 'sha256' => $hash,
                    'upload_key' => $request->input('upload_key'), 'page_count' => $file->getMimeType() === 'application/pdf' ? null : 1]);
                if ($expense) {
                    $this->recordChange($request->user(), $expense, 'attached');
                }

                return $document;
            }, 3);
            if ($document->path !== $path) {
                Storage::disk(config('filesystems.receipts_disk'))->delete($path);
            }

            $duplicate = ExpenseDocument::where('user_id', $request->user()->id)->where('sha256', $hash)
                ->whereNotNull('expense_id')->where('id', '!=', $document->id)
                ->when($expense, fn ($query) => $query->where('expense_id', '!=', $expense->id))
                ->with('expense')->latest('id')->get()->first(fn ($other) => $other->expense && Gate::allows('view', $other->expense));
            $document->setAttribute('duplicate_expense_id', $duplicate?->expense_id);

            return new ExpenseDocumentResource($document);
        } catch (\Throwable $error) {
            Storage::disk(config('filesystems.receipts_disk'))->delete($path);
            throw $error;
        }
    }

    public function file(Request $request, ExpenseDocument $document): StreamedResponse
    {
        $this->authorizeDocument($request, $document, 'view');
        $disk = Storage::disk(config('filesystems.receipts_disk'));
        abort_unless($disk->exists($document->path), 404);

        return $disk->response($document->path, $document->filename, ['Cache-Control' => 'private, no-store', 'X-Content-Type-Options' => 'nosniff'], 'inline');
    }

    public function destroy(Request $request, ExpenseDocument $document): Response
    {
        $this->authorizeDocument($request, $document, 'update');
        $path = $document->path;
        DB::transaction(function () use ($request, $document, $path): void {
            $document = ExpenseDocument::whereKey($document->id)->lockForUpdate()->firstOrFail();
            $this->authorizeDocument($request, $document, 'update');
            if ($document->expense && $document->expense->receipt_image_path === $path) {
                $document->expense->update(['receipt_image_path' => null]);
            }
            if ($document->expense) {
                $this->recordChange($request->user(), $document->expense, 'removed');
            }
            $document->delete();
        });
        Storage::disk(config('filesystems.receipts_disk'))->delete($path);

        return response()->noContent();
    }

    private function recordChange(User $actor, Expense $expense, string $action): void
    {
        ActivityLog::create(['group_id' => $expense->group_id, 'actor_id' => $actor->id,
            'subject_type' => $expense->getMorphClass(), 'subject_id' => $expense->id,
            'event' => 'expense.updated', 'metadata' => ['document' => $action]]);
        DomainChanged::dispatch('expense', 'updated', $expense->id, $expense->group_id,
            app(RealtimeAudience::class)->for('expense', $expense->id));
    }

    public function authorizeDocument(Request $request, ExpenseDocument $document, string $ability): void
    {
        if ($document->expense_id !== null) {
            abort_unless($document->expense, 404);
            Gate::authorize($ability, $document->expense);
        } else {
            abort_unless($document->user_id === $request->user()->id && $document->created_at->gt(now()->subHours(48)), 404);
        }
    }
}
