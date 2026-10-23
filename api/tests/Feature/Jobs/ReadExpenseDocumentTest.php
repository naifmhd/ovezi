<?php

use App\Exceptions\DocumentScanProblem;
use App\Jobs\ReadExpenseDocument;
use App\Models\DocumentScan;
use App\Models\Expense;
use App\Models\ExpenseDocument;
use App\Models\User;
use App\Services\DocumentScanQuota;
use Illuminate\Http\UploadedFile;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Http;
use Illuminate\Support\Facades\Storage;

function readableDocument(): DocumentScan
{
    Storage::fake('receipts');
    config(['filesystems.receipts_disk' => 'receipts', 'document_scanning.ocr_key' => 'test-ocr', 'document_scanning.groq_key' => 'test-groq']);
    $user = User::factory()->create();
    $path = UploadedFile::fake()->image('bill.jpg', 600, 800)->store('documents', 'receipts');
    $doc = ExpenseDocument::factory()->create(['user_id' => $user->id, 'path' => $path]);

    return DocumentScan::factory()->create(['expense_document_id' => $doc->id, 'user_id' => $user->id]);
}

function receiptResult(): array
{
    return ['document_type' => 'receipt', 'merchant' => 'Synthetic Cafe', 'category' => 'Food', 'date' => '2026-10-23', 'currency' => 'MVR', 'total' => '110.00',
        'amount_paid' => '110.00', 'amount_due' => '0.00', 'invoice_number' => null, 'due_date' => null,
        'items' => [['label' => 'Dinner', 'quantity' => '1', 'amount' => '100.00', 'page' => 1, 'evidence' => 'Dinner 100.00']],
        'adjustments' => [['label' => 'Tax', 'amount' => '10.00']], 'warnings' => []];
}

it('reads privately through fixed free endpoints and leaves only review suggestions', function () {
    $scan = readableDocument();
    Http::preventStrayRequests();
    Http::fake([
        'https://api.ocr.space/parse/image' => Http::response(['OCRExitCode' => 1, 'IsErroredOnProcessing' => false, 'ParsedResults' => [['FileParseExitCode' => 1, 'ParsedText' => 'Dinner 100.00 Tax 10.00 Total 110.00']]]),
        'https://api.groq.com/openai/v1/chat/completions' => Http::response(['choices' => [['finish_reason' => 'stop', 'message' => ['content' => json_encode(receiptResult())]]], 'usage' => ['total_tokens' => 1000, 'prompt_tokens' => 700, 'completion_tokens' => 300]]),
    ]);

    app()->call([new ReadExpenseDocument($scan->id), 'handle']);

    expect($scan->fresh()->status)->toBe('ready');
    expect($scan->fresh()->result['total'])->toBe('110.00');
    expect(Expense::count())->toBe(0);
    Http::assertSentCount(2);
    Http::assertSent(fn ($request) => $request->url() === 'https://api.groq.com/openai/v1/chat/completions'
        && $request['model'] === 'openai/gpt-oss-20b' && $request['response_format']['json_schema']['strict'] === true && ! isset($request['tools']));
    expect(DB::table('document_scans')->value('result'))->not->toContain('Synthetic Cafe');
});

it('treats partial OCR as incomplete and never sends it to the model', function () {
    $scan = readableDocument();
    Http::preventStrayRequests();
    Http::fake(['https://api.ocr.space/parse/image' => Http::response(['OCRExitCode' => 2, 'IsErroredOnProcessing' => false, 'ParsedResults' => [['FileParseExitCode' => 1, 'ParsedText' => 'Some text']]])]);

    app()->call([new ReadExpenseDocument($scan->id), 'handle']);

    expect($scan->fresh()->status)->toBe('failed');
    Http::assertSentCount(1);
});

it('honors provider backoff and preserves OCR for an explicit retry', function () {
    $scan = readableDocument();
    $scan->update(['ocr_data' => ['text' => 'Dinner 100.00 Tax 10.00 Total 110.00', 'pages' => []]]);
    Http::preventStrayRequests();
    Http::fake(['https://api.groq.com/openai/v1/chat/completions' => Http::response(['error' => 'private provider detail'], 429, ['retry-after' => '120'])]);

    app()->call([new ReadExpenseDocument($scan->id), 'handle']);

    expect($scan->fresh()->status)->toBe('waiting');
    expect($scan->fresh()->retry_at->isFuture())->toBeTrue();
    expect($scan->fresh()->error_message)->not->toContain('private provider detail');
    expect($scan->fresh()->ocr_data['text'])->toContain('Dinner');
    Http::assertSentCount(1);
});

it('reserves shared tokens before calls and cannot exceed the configured daily budget', function () {
    config(['document_scanning.groq_daily_tokens' => 100, 'document_scanning.groq_minute_tokens' => 1000]);
    $quota = app(DocumentScanQuota::class);
    $quota->reserve('groq', 80);

    expect(fn () => $quota->reserve('groq', 21))->toThrow(DocumentScanProblem::class);
    expect(DB::table('document_scan_quotas')->where('bucket', 'groq:day:'.now()->utc()->format('Ymd'))->value('used'))->toBe(80);
});

it('settles completed token reservations against their original windows', function () {
    config(['document_scanning.groq_daily_tokens' => 200, 'document_scanning.groq_minute_tokens' => 100]);
    $quota = app(DocumentScanQuota::class);
    $originalMinute = 'groq:minute:'.now()->utc()->format('YmdHi');
    $first = $quota->reserve('groq', 80);
    $this->travel(1)->minutes();
    $quota->reserve('groq', 80);

    $quota->reconcile($first, 80, 20);

    expect(DB::table('document_scan_quotas')->where('bucket', $originalMinute)->value('used'))->toBe(20);
    expect(DB::table('document_scan_quotas')->where('bucket', 'groq:day:'.now()->utc()->format('Ymd'))->value('used'))->toBe(100);
    expect(DB::table('document_scan_quotas')->where('bucket', 'groq:minute:'.now()->utc()->format('YmdHi'))->value('used'))->toBe(80);
});

it('shares provider cooldown across workers and accounts after low remaining capacity', function () {
    $quota = app(DocumentScanQuota::class);
    $response = Http::response([], 200, ['x-ratelimit-remaining-tokens' => '100', 'x-ratelimit-reset-tokens' => '1m2s']);
    Http::fake(['https://synthetic.example.test/limits' => $response]);
    $quota->observe('groq', Http::get('https://synthetic.example.test/limits'), 5000);

    expect(fn () => $quota->reserve('groq', 5000))->toThrow(DocumentScanProblem::class);
    $this->travel(63)->seconds();
    expect($quota->reserve('groq', 5000))->toBeArray();
});

it('verifies table evidence across whitespace without accepting changed amounts', function (string $evidence, bool $valid) {
    $scan = readableDocument();
    $scan->update(['ocr_data' => ['text' => "Page 1:\nDinner\t100.00\t\r\nTax\t10.00\t\r\nTotal\t110.00", 'pages' => []]]);
    $result = receiptResult();
    $result['items'][0]['evidence'] = $evidence;
    Http::preventStrayRequests();
    Http::fake(['https://api.groq.com/openai/v1/chat/completions' => Http::response([
        'choices' => [['finish_reason' => 'stop', 'message' => ['content' => json_encode($result)]]], 'usage' => ['total_tokens' => 1000],
    ])]);

    app()->call([new ReadExpenseDocument($scan->id), 'handle']);

    expect($scan->fresh()->status)->toBe('ready');
    expect($scan->fresh()->result['items'][0]['evidence'])->toBe($valid ? $evidence : '');
    expect($scan->fresh()->result['warnings'])->toHaveCount($valid ? 0 : 1);
    Http::assertSentCount(1);
})->with(['table whitespace' => ['Dinner 100.00', true], 'changed amount' => ['Dinner 999.00', false]]);

it('warns about omitted charges without inventing an adjustment or posting an expense', function () {
    $scan = readableDocument();
    $scan->update(['ocr_data' => ['text' => 'Dinner 100.00 Tax 10.00 Total 110.00', 'pages' => []]]);
    $result = receiptResult();
    $result['adjustments'] = [];
    Http::preventStrayRequests();
    Http::fake(['https://api.groq.com/openai/v1/chat/completions' => Http::response([
        'choices' => [['finish_reason' => 'stop', 'message' => ['content' => json_encode($result)]]], 'usage' => ['total_tokens' => 1000],
    ])]);

    app()->call([new ReadExpenseDocument($scan->id), 'handle']);

    expect($scan->fresh()->status)->toBe('ready');
    expect($scan->fresh()->result['adjustments'])->toBe([]);
    expect($scan->fresh()->result['warnings'])->toContain('Items and shared charges do not match the printed total. Review missing lines, tax and discounts before splitting.');
    $this->assertDatabaseCount('expenses', 0);
    Http::assertSentCount(1);
});
