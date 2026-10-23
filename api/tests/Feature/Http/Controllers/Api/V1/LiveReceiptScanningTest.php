<?php

use App\Jobs\ReadExpenseDocument;
use App\Jobs\SendExpenseCreatedPushNotifications;
use App\Models\Currency;
use App\Models\DocumentScan;
use App\Models\Expense;
use App\Models\ExpenseDocument;
use App\Models\Group;
use App\Models\GroupMember;
use App\Models\User;
use Brick\Math\BigDecimal;
use Dompdf\Dompdf;
use Illuminate\Http\UploadedFile;
use Illuminate\Support\Facades\File;
use Illuminate\Support\Facades\Http;
use Illuminate\Support\Facades\Queue;
use Illuminate\Support\Facades\Storage;
use Illuminate\Support\Str;

it('scans a real provider receipt and saves reviewed item shares without touching existing records', function (string $format) {
    if (getenv('RUN_LIVE_RECEIPT_SCAN') !== '1') {
        $this->markTestSkipped('Opt in with RUN_LIVE_RECEIPT_SCAN=1; this calls the configured OCR.space and Groq accounts.');
    }
    expect(app()->environment())->toBe('testing');
    expect(config('database.default'))->toBe('sqlite');
    expect(config('database.connections.sqlite.database'))->toBe(':memory:');
    expect(filled(config('document_scanning.ocr_key')))->toBeTrue();
    expect(filled(config('document_scanning.groq_key')))->toBeTrue();
    Http::preventStrayRequests();
    Http::allowStrayRequests(['https://api.ocr.space/parse/image', 'https://api.groq.com/openai/v1/chat/completions']);
    Http::record();
    Queue::fake([ReadExpenseDocument::class, SendExpenseCreatedPushNotifications::class]);
    Storage::fake('live-receipt-test');
    config(['filesystems.receipts_disk' => 'live-receipt-test']);
    Currency::factory()->mvr()->create();
    $payer = User::factory()->create(['name' => 'Synthetic Payer', 'default_currency_code' => 'MVR']);
    $owners = User::factory()->count(2)->sequence(['name' => 'Synthetic Dinner Owner'], ['name' => 'Synthetic Lunch Owner'])->create(['default_currency_code' => 'MVR']);
    $group = Group::factory()->for($payer, 'creator')->create(['name' => 'Synthetic receipt scan test', 'reporting_currency_code' => 'MVR']);
    GroupMember::factory()->owner()->for($group)->for($payer)->create();
    foreach ($owners as $owner) {
        GroupMember::factory()->for($group)->for($owner)->create();
    }
    $bytes = file_get_contents(base_path('tests/Fixtures/receipts/clear-receipt.png'));
    $filename = 'synthetic-receipt.png';
    if ($format !== 'photo') {
        $pdf = new Dompdf;
        $pdf->loadHtml($format === 'scanned-pdf'
            ? '<img style="width:100%" src="data:image/png;base64,'.base64_encode($bytes).'">'
            : '<h1>SYNTHETIC HARBOUR CAFE</h1><pre>TEST RECEIPT - NO REAL PURCHASE
Date: 2026-10-23
Receipt: TEST-001
Currency: MVR
Item       Qty       Line total
Dinner       1            60.00
Lunch        1            40.00
Subtotal                 100.00
Tax (added to subtotal)   10.00
GRAND TOTAL MVR          110.00
Amount paid MVR          110.00
Amount due MVR             0.00</pre>');
        $pdf->render();
        $bytes = $pdf->output();
        $filename = 'synthetic-receipt.pdf';
    }
    $upload = $this->actingAs($payer)->postJson('/api/v1/documents', [
        'document' => UploadedFile::fake()->createWithContent($filename, $bytes), 'upload_key' => (string) Str::uuid(),
    ])->assertCreated();
    $documentId = $upload->json('data.id');
    Http::assertNothingSent();
    $start = $this->postJson('/api/v1/documents/'.$documentId.'/scans', ['consent' => true, 'first_page' => 1, 'last_page' => 1])->assertAccepted();
    $scanId = $start->json('data.id');
    Queue::assertPushed(ReadExpenseDocument::class, 1);

    $started = microtime(true);
    app()->call([new ReadExpenseDocument($scanId), 'handle']);

    $scan = DocumentScan::findOrFail($scanId);
    $directory = base_path('../output/live-receipt-test');
    File::ensureDirectoryExists($directory);
    $report = [
        'format' => $format, 'tested_at' => now()->toIso8601String(), 'database' => 'isolated in-memory SQLite',
        'scan_status' => $scan->status, 'error_code' => $scan->error_code, 'error_message' => $scan->error_message,
        'seconds' => round(microtime(true) - $started, 2), 'input_tokens' => $scan->input_tokens, 'output_tokens' => $scan->output_tokens,
        'providers' => Http::recorded()->map(fn ($pair) => [
            'host' => parse_url($pair[0]->url(), PHP_URL_HOST), 'status' => $pair[1]?->status(),
            'ocr_exit_code' => $pair[1]?->json('OCRExitCode'), 'provider_error_code' => $pair[1]?->json('error.code'),
            'provider_error_type' => $pair[1]?->json('error.type'),
        ])->all(), 'result' => $scan->result,
        'synthetic_ocr_text' => $scan->ocr_data['text'] ?? null,
        'synthetic_model_items' => Http::recorded(fn ($request) => str_contains($request->url(), 'api.groq.com'))->map(fn ($pair) => json_decode($pair[1]?->json('choices.0.message.content', '{}'), true)['items'] ?? [])->first(),
    ];
    File::put($directory.'/result-'.$format.'.json', json_encode($report, JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES));
    expect($scan->status, $scan->error_message ?? 'Scan must be ready for review')->toBe('ready');
    $review = $this->getJson('/api/v1/document-scans/'.$scanId)->assertOk()->json('data.result');
    expect($review['currency'])->toBe('MVR');
    expect(BigDecimal::of($review['total'])->multipliedBy(100)->toInt())->toBe(11000);
    expect($review['date'])->toBe('2026-10-23');
    expect($review['items'])->toHaveCount(2);
    $minor = fn (string $amount): int => BigDecimal::of($amount)->multipliedBy(100)->toInt();
    $items = array_map(function (array $item) use ($owners, $minor): array {
        $dinner = str_contains(strtolower($item['label']), 'dinner');
        expect($minor($item['amount']))->toBe($dinner ? 6000 : 4000);

        return ['label' => $item['label'], 'quantity' => $item['quantity'], 'amount_minor' => $minor($item['amount']),
            'weights' => [['key' => 'user:'.$owners[$dinner ? 0 : 1]->id, 'weight' => 1]]];
    }, $review['items']);
    $adjustments = array_map(fn ($row) => ['label' => $row['label'], 'amount_minor' => $minor($row['amount'])], $review['adjustments']);
    $reviewCorrections = [];
    if (array_sum(array_column($adjustments, 'amount_minor')) !== 1000) {
        expect($review['warnings'])->toContain('Items and shared charges do not match the printed total. Review missing lines, tax and discounts before splitting.');
        $reviewCorrections[] = 'Confirmed the printed MVR 10.00 tax in review.';
    }
    $this->assertDatabaseCount('expenses', 0);
    $payload = [
        'expense_type' => 'group', 'group_id' => $group->id, 'payer_user_id' => $payer->id, 'amount_minor' => 11000,
        'currency_code' => 'MVR', 'description' => $review['merchant'], 'category' => $review['category'], 'occurred_at' => $review['date'],
        'split_type' => 'exact', 'participants' => [
            ['user_id' => $payer->id, 'value' => 0, 'included_in_split' => false],
            ['user_id' => $owners[0]->id, 'value' => 6600], ['user_id' => $owners[1]->id, 'value' => 4400],
        ],
        'item_split' => ['currency_code' => 'MVR', 'items' => $items, 'adjustments' => $adjustments, 'adjustment_split' => 'proportional'],
        'document_ids' => [$documentId], 'applied_scan_id' => $scanId, 'payment_confirmed' => true,
    ];
    if ($reviewCorrections !== []) {
        $this->postJson('/api/v1/expenses', $payload)->assertUnprocessable()->assertJsonValidationErrors('item_split');
        $payload['item_split']['adjustments'] = [['label' => 'Tax confirmed against original', 'amount_minor' => 1000]];
    }
    $this->postJson('/api/v1/expenses', [...$payload, 'payment_confirmed' => false])->assertUnprocessable()->assertJsonValidationErrors('payment_confirmed');
    $headers = ['Idempotency-Key' => (string) Str::uuid()];
    $saved = $this->postJson('/api/v1/expenses', $payload, $headers)->assertCreated();
    $this->postJson('/api/v1/expenses', $payload, $headers)->assertCreated()->assertHeader('Idempotency-Replayed', 'true');
    $this->assertDatabaseCount('expenses', 1);
    $expense = Expense::findOrFail($saved->json('data.id'));
    expect($expense->splits->where('user_id', $owners[0]->id)->first()->amount_owed_minor)->toBe(6600);
    expect($expense->splits->where('user_id', $owners[1]->id)->first()->amount_owed_minor)->toBe(4400);
    expect($expense->splits->where('user_id', $payer->id)->first()->amount_paid_minor)->toBe(11000);
    expect(ExpenseDocument::findOrFail($documentId)->expense_id)->toBe($expense->id);
    expect($scan->fresh()->status)->toBe('applied');
    $this->getJson('/api/v1/groups/'.$group->id.'/spending')->assertOk()->assertJsonPath('data.total_minor', 11000)->assertJsonPath('data.expense_count', 1);
    $manual = $this->postJson('/api/v1/expenses', [
        'expense_type' => 'personal', 'payer_user_id' => $payer->id, 'amount_minor' => 11000, 'currency_code' => 'MVR',
        'description' => 'Synthetic manual expense with later invoice', 'occurred_at' => '2026-10-23',
    ])->assertCreated()->json('data.id');
    $pdf = new Dompdf;
    $pdf->loadHtml('<h1>Synthetic invoice TEST-002</h1><p>Dinner MVR 60.00. Lunch MVR 40.00. Tax MVR 10.00. Total MVR 110.00. Paid in full.</p>');
    $pdf->render();
    $this->postJson('/api/v1/documents', ['expense_id' => $manual,
        'document' => UploadedFile::fake()->createWithContent('synthetic-invoice.pdf', $pdf->output()), 'upload_key' => (string) Str::uuid(),
    ])->assertCreated();
    expect(Expense::findOrFail($manual)->lock_version)->toBe(1);
    expect(Expense::findOrFail($manual)->amount_minor)->toBe(11000);
    Http::assertSentCount($format === 'text-pdf' ? 1 : 2);
    $report['flow_passed'] = true;
    $report['review_corrections'] = $reviewCorrections;
    $report['saved_shares_minor'] = [6600, 4400];
    $report['paid_minor'] = 11000;
    $report['idempotent_save'] = true;
    $report['later_pdf_attachment_preserved_finances'] = true;
    File::put($directory.'/result-'.$format.'.json', json_encode($report, JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES));
})->with(['photo', 'scanned-pdf', 'text-pdf'])->group('live-receipt');
