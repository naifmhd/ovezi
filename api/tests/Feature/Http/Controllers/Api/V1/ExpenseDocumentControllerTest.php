<?php

use App\Actions\DeleteAccount;
use App\Jobs\ReadExpenseDocument;
use App\Models\Currency;
use App\Models\DocumentScan;
use App\Models\Expense;
use App\Models\ExpenseDocument;
use App\Models\Group;
use App\Models\GroupMember;
use App\Models\User;
use App\Services\PersonalDataExporter;
use Illuminate\Http\UploadedFile;
use Illuminate\Support\Facades\Http;
use Illuminate\Support\Facades\Queue;
use Illuminate\Support\Facades\Storage;
use Illuminate\Support\Str;

function documentContext(): array
{
    Currency::factory()->mvr()->create();
    $user = User::factory()->create(['default_currency_code' => 'MVR']);
    Storage::fake('receipts');
    config(['filesystems.receipts_disk' => 'receipts', 'document_scanning.ocr_key' => null, 'document_scanning.groq_key' => null]);
    $expense = Expense::factory()->create(['expense_type' => 'personal', 'created_by' => $user->id, 'payer_user_id' => $user->id, 'currency_code' => 'MVR', 'reporting_currency_code' => 'MVR']);

    return [$user, $expense];
}

it('attaches multiple documents to an existing manual record without changing finances', function () {
    [$user, $expense] = documentContext();
    Http::preventStrayRequests();
    $payload = ['document' => UploadedFile::fake()->image('bill.jpg'), 'expense_id' => $expense->id, 'upload_key' => Str::uuid()->toString()];

    $first = $this->actingAs($user)->postJson('/api/v1/documents', $payload)->assertCreated();
    $this->postJson('/api/v1/documents', $payload)->assertOk()->assertJsonPath('data.id', $first->json('data.id'));
    $this->postJson('/api/v1/documents', [...$payload, 'document' => UploadedFile::fake()->image('second.jpg', 50, 60), 'upload_key' => Str::uuid()->toString()])->assertCreated();

    $this->getJson('/api/v1/documents?expense_id='.$expense->id)->assertOk()->assertJsonCount(2, 'data')->assertJsonPath('meta.can_scan', false);
    expect($expense->fresh()->amount_minor)->toBe(1500);
    expect($expense->fresh()->lock_version)->toBe(1);
    Http::assertNothingSent();
});

it('keeps draft documents private and rejects oversized and non-document uploads', function () {
    [$user] = documentContext();
    $response = $this->actingAs($user)->postJson('/api/v1/documents', ['document' => UploadedFile::fake()->image('draft.jpg'), 'upload_key' => Str::uuid()->toString()])->assertCreated();
    $id = $response->json('data.id');
    $this->actingAs(User::factory()->create())->getJson('/api/v1/documents/'.$id.'/file')->assertNotFound();
    $this->postJson('/api/v1/documents/'.$id.'/scans', ['consent' => true, 'first_page' => 1, 'last_page' => 1])->assertNotFound();
    $this->actingAs($user)->postJson('/api/v1/documents', ['document' => UploadedFile::fake()->create('too-big.pdf', 10241, 'application/pdf'), 'upload_key' => Str::uuid()->toString()])->assertUnprocessable();
    $this->postJson('/api/v1/documents', ['document' => UploadedFile::fake()->create('payload.html', 1, 'text/html'), 'upload_key' => Str::uuid()->toString()])->assertUnprocessable();
});

it('requires consent, queues a single reusable scan, and rejects too many pages', function () {
    [$user, $expense] = documentContext();
    Queue::fake([ReadExpenseDocument::class]);
    config(['document_scanning.ocr_key' => 'test-ocr', 'document_scanning.groq_key' => 'test-groq']);
    $doc = ExpenseDocument::factory()->create(['expense_id' => $expense->id, 'user_id' => $user->id]);
    $this->actingAs($user)->postJson('/api/v1/documents/'.$doc->id.'/scans', ['first_page' => 1, 'last_page' => 1])->assertUnprocessable();
    $this->postJson('/api/v1/documents/'.$doc->id.'/scans', ['consent' => true, 'first_page' => 1, 'last_page' => 4])->assertUnprocessable();

    $scan = $this->postJson('/api/v1/documents/'.$doc->id.'/scans', ['consent' => true, 'first_page' => 1, 'last_page' => 1])->assertAccepted();
    $this->postJson('/api/v1/documents/'.$doc->id.'/scans', ['consent' => true, 'first_page' => 1, 'last_page' => 1])->assertAccepted()->assertJsonPath('data.id', $scan->json('data.id'));

    expect(DocumentScan::count())->toBe(1);
    Queue::assertPushed(ReadExpenseDocument::class, 1);
});

it('atomically attaches a reviewed draft scan through normal expense creation', function () {
    [$user] = documentContext();
    $doc = ExpenseDocument::factory()->create(['user_id' => $user->id]);
    $scan = DocumentScan::factory()->create(['expense_document_id' => $doc->id, 'user_id' => $user->id, 'status' => 'ready']);

    $response = $this->actingAs($user)->postJson('/api/v1/expenses', ['expense_type' => 'personal', 'payer_user_id' => $user->id,
        'amount_minor' => 11000, 'currency_code' => 'MVR', 'description' => 'Reviewed invoice', 'occurred_at' => '2026-10-23T12:00:00+05:00',
        'document_ids' => [$doc->id], 'applied_scan_id' => $scan->id, 'payment_confirmed' => true])->assertCreated();

    expect($doc->fresh()->expense_id)->toBe($response->json('data.id'));
    expect($scan->fresh()->status)->toBe('applied');
});

it('rejects stale financial edits and unconfirmed scanned payments', function () {
    [$user, $expense] = documentContext();
    $doc = ExpenseDocument::factory()->create(['expense_id' => $expense->id, 'user_id' => $user->id]);
    $scan = DocumentScan::factory()->create(['expense_document_id' => $doc->id, 'user_id' => $user->id, 'status' => 'ready', 'expense_version' => 1]);
    $expense->update(['description' => 'Changed elsewhere']);
    $payload = ['expense_type' => 'personal', 'payer_user_id' => $user->id, 'amount_minor' => 11000, 'currency_code' => 'MVR',
        'description' => 'Attempted change', 'occurred_at' => '2026-10-23', 'document_ids' => [$doc->id], 'applied_scan_id' => $scan->id, 'payment_confirmed' => true, 'expected_version' => 1];

    $this->actingAs($user)->putJson('/api/v1/expenses/'.$expense->id, $payload)->assertConflict();
    $scan->update(['expense_version' => $expense->fresh()->lock_version]);
    $this->putJson('/api/v1/expenses/'.$expense->id, [...$payload, 'expected_version' => $expense->fresh()->lock_version, 'payment_confirmed' => false])->assertUnprocessable()->assertJsonValidationErrors('payment_confirmed');
    $this->postJson('/api/v1/expenses', [...$payload, 'document_ids' => [], 'applied_scan_id' => null, 'expected_version' => null])->assertCreated();
    expect($expense->fresh()->description)->toBe('Changed elsewhere');
});

it('cleans private draft files after 48 hours while retaining attached evidence', function () {
    [$user, $expense] = documentContext();
    $draft = ExpenseDocument::factory()->create(['user_id' => $user->id, 'created_at' => now()->subHours(49)]);
    $attached = ExpenseDocument::factory()->create(['user_id' => $user->id, 'expense_id' => $expense->id, 'created_at' => now()->subHours(49)]);
    Storage::disk('receipts')->put($draft->path, 'draft');
    Storage::disk('receipts')->put($attached->path, 'keep');

    $this->artisan('documents:purge-drafts')->assertSuccessful();

    $this->assertModelMissing($draft);
    $this->assertModelExists($attached);
    Storage::disk('receipts')->assertMissing($draft->path);
    Storage::disk('receipts')->assertExists($attached->path);
});

it('validates the saved item breakdown independently of submitted participant amounts', function () {
    [$user] = documentContext();
    $group = Group::factory()->for($user, 'creator')->create(['reporting_currency_code' => 'MVR']);
    GroupMember::factory()->owner()->for($group)->for($user)->create();
    $owners = User::factory()->count(2)->create(['default_currency_code' => 'MVR']);
    foreach ($owners as $owner) {
        GroupMember::factory()->for($group)->for($owner)->create();
    }
    $items = ['currency_code' => 'MVR', 'items' => [
        ['label' => 'Dinner', 'quantity' => '1', 'amount_minor' => 6000, 'weights' => [['key' => 'user:'.$owners[0]->id, 'weight' => 1]]],
        ['label' => 'Lunch', 'quantity' => '1', 'amount_minor' => 4000, 'weights' => [['key' => 'user:'.$owners[1]->id, 'weight' => 1]]],
    ], 'adjustments' => [['label' => 'Tax', 'amount_minor' => 1000]], 'adjustment_split' => 'proportional'];
    $payload = ['expense_type' => 'group', 'group_id' => $group->id, 'payer_user_id' => $user->id, 'amount_minor' => 11000,
        'currency_code' => 'MVR', 'description' => 'Assigned meal', 'occurred_at' => '2026-10-23', 'split_type' => 'exact', 'item_split' => $items,
        'participants' => [['user_id' => $user->id, 'value' => 0, 'included_in_split' => false], ['user_id' => $owners[0]->id, 'value' => 6600], ['user_id' => $owners[1]->id, 'value' => 4400]]];

    $response = $this->actingAs($user)->postJson('/api/v1/expenses', $payload)->assertCreated()->assertJsonPath('data.item_split.items.0.label', 'Dinner');
    $expense = Expense::findOrFail($response->json('data.id'));
    expect($expense->splits->sum('amount_paid_minor'))->toBe(11000);
    expect($expense->splits->sum('amount_owed_minor'))->toBe(11000);
    expect($expense->splits->where('user_id', $user->id)->first()->amount_owed_minor)->toBe(0);
    $payload['participants'][1]['value'] = 6500;
    $payload['participants'][2]['value'] = 4500;
    $this->postJson('/api/v1/expenses', [...$payload, 'description' => 'Tampered meal'])->assertUnprocessable()->assertJsonValidationErrors('item_split');
    expect($group->expenses()->count())->toBe(1);
});

it('requires another explicit review when an unchanged document outlives its expense version', function () {
    [$user, $expense] = documentContext();
    Queue::fake([ReadExpenseDocument::class]);
    config(['document_scanning.ocr_key' => 'test-ocr', 'document_scanning.groq_key' => 'test-groq']);
    $doc = ExpenseDocument::factory()->create(['expense_id' => $expense->id, 'user_id' => $user->id]);
    $scan = DocumentScan::factory()->create(['expense_document_id' => $doc->id, 'user_id' => $user->id, 'status' => 'ready', 'expense_version' => 1, 'result' => ['merchant' => 'Same document']]);
    $expense->update(['description' => 'Current expense']);

    $response = $this->actingAs($user)->postJson('/api/v1/documents/'.$doc->id.'/scans', ['consent' => true, 'first_page' => 1, 'last_page' => 1])->assertAccepted();

    $review = DocumentScan::findOrFail($response->json('data.id'));
    expect($review->id)->not->toBe($scan->id);
    expect($review->expense_version)->toBe($expense->fresh()->lock_version);
    expect($review->result)->toBe($scan->result);
    Queue::assertNothingPushed();
});

it('warns about an authorized identical receipt on another expense', function () {
    [$user, $expense] = documentContext();
    $image = UploadedFile::fake()->image('bill.jpg');
    $this->actingAs($user)->postJson('/api/v1/documents', ['document' => $image, 'expense_id' => $expense->id, 'upload_key' => Str::uuid()->toString()])->assertCreated();

    $this->postJson('/api/v1/documents', ['document' => $image, 'upload_key' => Str::uuid()->toString()])->assertCreated()->assertJsonPath('data.duplicate_expense_id', $expense->id);
});

it('exports owned scan suggestions and expires private drafts when an account is deleted', function () {
    [$user, $expense] = documentContext();
    $draft = ExpenseDocument::factory()->create(['user_id' => $user->id]);
    $attached = ExpenseDocument::factory()->create(['user_id' => $user->id, 'expense_id' => $expense->id]);
    $scan = DocumentScan::factory()->create(['expense_document_id' => $draft->id, 'user_id' => $user->id, 'status' => 'ready', 'result' => ['merchant' => 'Owned suggestion']]);
    DocumentScan::factory()->create(['result' => ['merchant' => 'Other account']]);

    $export = app(PersonalDataExporter::class)->export($user);

    expect($export['draft_documents'])->toHaveCount(1);
    expect($export['document_scans'])->toHaveCount(1);
    expect($export['document_scans'][0]['result']['merchant'])->toBe('Owned suggestion');
    expect($export['expenses'][0]['documents'])->toHaveCount(1);
    Queue::fake();
    app(DeleteAccount::class)->deleteVerified($user);
    expect($draft->fresh()->created_at->lt(now()->subHours(48)))->toBeTrue();
    expect(DocumentScan::whereKey($scan->id)->exists())->toBeFalse();
    expect($attached->fresh())->not->toBeNull();
});
