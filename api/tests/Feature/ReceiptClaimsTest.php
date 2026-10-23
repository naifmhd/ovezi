<?php

use App\Models\Currency;
use App\Models\Expense;
use App\Models\Group;
use App\Models\GroupMember;
use App\Models\ReceiptClaimSession;
use App\Models\User;
use App\Services\ItemSplitCalculator;
use App\Services\ReceiptClaims;
use Tests\TestCase;

function receiptClaimContext(): array
{
    Currency::factory()->mvr()->create();
    [$owner, $alice, $bob] = User::factory()->count(3)->create(['default_currency_code' => 'MVR'])->all();
    $group = Group::factory()->create(['created_by' => $owner->id, 'reporting_currency_code' => 'MVR']);
    foreach ([$owner, $alice, $bob] as $person) {
        GroupMember::factory()->create(['group_id' => $group->id, 'user_id' => $person->id, 'placeholder_id' => null]);
    }
    $payload = ['group_id' => $group->id, 'label' => 'Synthetic receipt', 'currency_code' => 'MVR', 'total_minor' => 11000,
        'participant_keys' => ['user:'.$owner->id, 'user:'.$alice->id, 'user:'.$bob->id],
        'item_split' => ['currency_code' => 'MVR', 'items' => [['label' => 'Dinner', 'amount_minor' => 6000, 'quantity' => '1', 'weights' => []], ['label' => 'Lunch', 'amount_minor' => 4000, 'quantity' => '1', 'weights' => []]],
            'adjustments' => [['label' => 'Tax', 'amount_minor' => 1000]], 'adjustment_split' => 'proportional']];

    return [$owner, $alice, $bob, $group, $payload];
}

function receiptClaimJoin(TestCase $test, ReceiptClaimSession $session, int $index): array
{
    $test->withSession(['receipt_claims' => []])->post(route('receipt-claims.join', ['token' => $session->token]), ['participant' => $session->participants[$index]['id']])->assertRedirect();

    return session('receipt_claims.'.$session->id);
}

it('creates and resumes a private snapshot without modifying financial records', function () {
    [$owner, , , , $payload] = receiptClaimContext();
    $this->postJson('/api/v1/receipt-claim-sessions', $payload)->assertUnauthorized();
    $result = $this->actingAs($owner)->postJson('/api/v1/receipt-claim-sessions', $payload)->assertCreated();
    $id = $result->json('data.id');
    $this->postJson('/api/v1/receipt-claim-sessions', $payload)->assertOk()->assertJsonPath('data.id', $id);
    $session = ReceiptClaimSession::findOrFail($id);
    expect($session->getRawOriginal('token'))->not->toContain($session->token);
    expect($session->getRawOriginal('snapshot'))->not->toContain('Synthetic receipt');
    expect($result->getContent())->not->toContain('credential_hash')->not->toContain('token_hash')->not->toContain($owner->email);
    $this->assertDatabaseCount('expenses', 0);
    $this->assertDatabaseCount('receipt_claim_sessions', 1);
});

it('allows guests without accounts to choose only their own items and merges other people’s claims', function () {
    [$owner, $alice, $bob, , $payload] = receiptClaimContext();
    $session = app(ReceiptClaims::class)->create($owner, $payload);
    $url = route('receipt-claims.show', ['token' => $session->token]);
    $this->get($url)->assertOk()->assertSee('Choose your name')->assertHeader('Referrer-Policy', 'no-referrer')->assertHeader('X-Robots-Tag', 'noindex, nofollow')->assertDontSee($alice->email)->assertDontSee('user:'.$alice->id)->assertDontSee('credential_hash');
    $a = receiptClaimJoin($this, $session, 1);
    $b = receiptClaimJoin($this, $session->fresh(), 2);
    $this->withSession(['receipt_claims' => [$session->id => $a]])->post($url.'/items', ['revision' => '0', 'items' => ['0'], 'participant' => $session->participants[2]['id']])->assertRedirect();
    $this->withSession(['receipt_claims' => [$session->id => $b]])->post($url.'/items', ['revision' => 0, 'items' => [1]])->assertRedirect();
    $split = $session->fresh()->item_split;
    expect($split['items'][0]['weights'])->toBe([['key' => 'user:'.$alice->id, 'weight' => 1]]);
    expect($split['items'][1]['weights'])->toBe([['key' => 'user:'.$bob->id, 'weight' => 1]]);
    expect(app(ItemSplitCalculator::class)->calculate($split, 11000, $payload['participant_keys']))->toBe(['user:'.$owner->id => 0, 'user:'.$alice->id => 6600, 'user:'.$bob->id => 4400]);
    $this->get($url)->assertOk()->assertSee('MVR 44.00');
    $this->assertDatabaseCount('expenses', 0);
});

it('rejects cross-group members, mismatched totals, arbitrary assignments and unauthorized hosts', function () {
    [$owner, , , , $payload] = receiptClaimContext();
    $outsider = User::factory()->create();
    $this->actingAs($outsider)->postJson('/api/v1/receipt-claim-sessions', $payload)->assertNotFound();
    $this->actingAs($owner)->postJson('/api/v1/receipt-claim-sessions', [...$payload, 'participant_keys' => ['user:'.$owner->id, 'user:'.$outsider->id]])->assertUnprocessable();
    $this->postJson('/api/v1/receipt-claim-sessions', [...$payload, 'total_minor' => 11100])->assertUnprocessable();
    $bad = $payload;
    $bad['item_split']['items'][0]['weights'] = [['key' => 'user:'.$outsider->id, 'weight' => 1]];
    $this->postJson('/api/v1/receipt-claim-sessions', $bad)->assertUnprocessable();
    $session = app(ReceiptClaims::class)->create($owner, $payload);
    $this->actingAs($outsider)->getJson('/api/v1/receipt-claim-sessions/'.$session->id)->assertNotFound();
    $this->postJson('/api/v1/receipt-claim-sessions/'.$session->id.'/close', ['revision' => 1])->assertNotFound();
    $this->deleteJson('/api/v1/receipt-claim-sessions/'.$session->id)->assertNotFound();
});

it('reserves each name for one browser and rejects stale own-claims updates', function () {
    [$owner, , , , $payload] = receiptClaimContext();
    $session = app(ReceiptClaims::class)->create($owner, $payload);
    $url = route('receipt-claims.show', ['token' => $session->token]);
    $a = receiptClaimJoin($this, $session, 1);
    $this->withSession(['receipt_claims' => []])->post($url.'/join', ['participant' => $session->participants[1]['id']])->assertConflict();
    $this->post($url.'/items', ['revision' => 0, 'items' => [0]])->assertForbidden();
    $this->withSession(['receipt_claims' => [$session->id => $a]])->post($url.'/items', ['revision' => 0, 'items' => [0]])->assertRedirect();
    $this->post($url.'/items', ['revision' => 0, 'items' => [1]])->assertConflict();
    $this->post($url.'/items', ['revision' => 1, 'items' => [200]])->assertSessionHasErrors('items.0');
    $this->post($url.'/items', ['revision' => 1, 'items' => []])->assertRedirect();
    expect($session->fresh()->item_split['items'][0]['weights'])->toBe([]);
});

it('lets only the organizer reset a reserved name and invalidates the old browser credential', function () {
    [$owner, $alice, , , $payload] = receiptClaimContext();
    $session = app(ReceiptClaims::class)->create($owner, $payload);
    $a = receiptClaimJoin($this, $session, 1);
    $pid = $session->participants[1]['id'];
    $path = '/api/v1/receipt-claim-sessions/'.$session->id.'/participants/'.$pid;
    $this->actingAs($alice)->deleteJson($path)->assertNotFound();
    $this->actingAs($owner)->deleteJson($path)->assertOk()->assertJsonPath('data.participants.1.joined', false);
    $this->withSession(['receipt_claims' => [$session->id => $a]])->post(route('receipt-claims.items', ['token' => $session->token]), ['revision' => 0, 'items' => [0]])->assertForbidden();
    receiptClaimJoin($this, $session->fresh(), 1);
});

it('requires the latest host revision before closing and safely replays a successful close', function () {
    [$owner, , , , $payload] = receiptClaimContext();
    $session = app(ReceiptClaims::class)->create($owner, $payload);
    $a = receiptClaimJoin($this, $session, 1);
    $path = '/api/v1/receipt-claim-sessions/'.$session->id.'/close';
    $this->actingAs($owner)->postJson($path, ['revision' => 1])->assertConflict();
    $revision = $session->fresh()->revision;
    $closed = $this->postJson($path, ['revision' => $revision])->assertOk()->assertJsonPath('data.status', 'closed');
    $this->postJson($path, ['revision' => $revision])->assertOk()->assertJsonPath('data.revision', $closed->json('data.revision'));
    $url = route('receipt-claims.show', ['token' => $session->token]);
    $this->get($url)->assertGone()->assertDontSee($payload['label']);
    $this->withSession(['receipt_claims' => [$session->id => $a]])->post($url.'/items', ['revision' => 0, 'items' => [0]])->assertGone();
    $this->assertDatabaseCount('expenses', 0);
});

it('expires links and invalidates them when the organizer or a participant leaves the group', function (string $change) {
    [$owner, $alice, , $group, $payload] = receiptClaimContext();
    $session = app(ReceiptClaims::class)->create($owner, $payload);
    if ($change === 'expiry') {
        $this->travel(25)->hours();
    } elseif ($change === 'archived') {
        $group->update(['archived_at' => now()]);
    } else {
        GroupMember::where('group_id', $group->id)->where('user_id', $change === 'owner' ? $owner->id : $alice->id)->update(['left_at' => now()]);
    }
    $this->get(route('receipt-claims.show', ['token' => $session->token]))->assertGone()->assertDontSee('Synthetic receipt');
})->with(['expiry', 'archived', 'owner', 'participant']);

it('does not share a different expense or apply claims after its financial version changes', function () {
    [$owner, , , $group, $payload] = receiptClaimContext();
    $expense = Expense::factory()->create(['group_id' => $group->id, 'created_by' => $owner->id, 'expense_type' => 'group', 'payer_user_id' => $owner->id, 'currency_code' => 'MVR', 'reporting_currency_code' => 'MVR']);
    $session = app(ReceiptClaims::class)->create($owner, [...$payload, 'expense_id' => $expense->id]);
    $expense->increment('lock_version');
    $this->get(route('receipt-claims.show', ['token' => $session->token]))->assertGone();
    $this->actingAs($owner)->postJson('/api/v1/receipt-claim-sessions/'.$session->id.'/close', ['revision' => 1])->assertGone();
    expect($expense->fresh()->amount_minor)->toBe(1500);
});

it('escapes receipt and participant text without exposing private profile or original receipt data', function () {
    [$owner, $alice, , , $payload] = receiptClaimContext();
    $alice->update(['name' => '<script>bad-name</script>']);
    $payload['label'] = '<img src=x onerror=bad-receipt>';
    $session = app(ReceiptClaims::class)->create($owner, $payload);
    $this->get(route('receipt-claims.show', ['token' => $session->token]))->assertOk()->assertSee($payload['label'])->assertSee($alice->name)->assertDontSee($payload['label'], false)->assertDontSee($alice->name, false)->assertDontSee($alice->email)->assertDontSee('documents/')->assertDontSee('credential_hash');
    $this->get('/receipt-claims/'.str_repeat('a', 64))->assertNotFound();
});

it('prunes expired temporary claims after seven days while retaining recent sessions', function () {
    [$owner, , , $group] = receiptClaimContext();
    $factory = ReceiptClaimSession::factory()->state(['group_id' => $group->id, 'created_by' => $owner->id]);
    $old = $factory->create(['expires_at' => now()->subDays(8)]);
    $recent = $factory->create(['expires_at' => now()->subDay()]);
    $open = $factory->create();
    $this->artisan('model:prune', ['--model' => [ReceiptClaimSession::class]])->assertExitCode(0);
    $this->assertModelMissing($old);
    $this->assertModelExists($recent);
    $this->assertModelExists($open);
});
