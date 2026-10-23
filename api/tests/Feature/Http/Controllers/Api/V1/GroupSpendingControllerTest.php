<?php

use App\ExpenseType;
use App\Models\Currency;
use App\Models\Expense;
use App\Models\ExpenseSplit;
use App\Models\Group;
use App\Models\GroupMember;
use App\Models\Placeholder;
use App\Models\Settlement;
use App\Models\User;

it('summarizes all spending using captured reporting amounts and the members own splits', function () {
    $currency = Currency::factory()->mvr()->create();
    Currency::factory()->create(['code' => 'USD']);
    $user = User::factory()->create(['default_currency_code' => $currency->code]);
    $group = Group::factory()->for($user, 'creator')->create(['reporting_currency_code' => $currency->code]);
    GroupMember::factory()->for($group)->for($user)->create();
    $claimed = Placeholder::factory()->create(['created_by' => $user->id, 'claimed_by' => $user->id, 'claimed_at' => now()]);
    $factory = Expense::factory()->state([
        'expense_type' => ExpenseType::Group,
        'group_id' => $group->id,
        'payer_user_id' => $user->id,
        'created_by' => $user->id,
        'currency_code' => $currency->code,
        'reporting_currency_code' => $currency->code,
    ]);
    $expenses = $factory->count(7)->create(['amount_minor' => 1000, 'reporting_amount_minor' => 1000, 'category' => 'food']);
    foreach ($expenses as $expense) {
        ExpenseSplit::factory()->for($expense)->for($user)->create(['amount_owed_minor' => 300, 'reporting_amount_owed_minor' => 300]);
    }
    $converted = $factory->create(['currency_code' => 'USD', 'amount_minor' => 100, 'reporting_amount_minor' => 1542, 'category' => ' Food ']);
    ExpenseSplit::factory()->for($converted)->create([
        'user_id' => null, 'placeholder_id' => $claimed->id,
        'amount_owed_minor' => 50, 'reporting_amount_owed_minor' => 771,
    ]);
    $factory->create(['amount_minor' => 500, 'reporting_amount_minor' => 500, 'category' => null]);
    $factory->create(['amount_minor' => 250, 'reporting_amount_minor' => 250, 'category' => '']);
    $factory->create(['amount_minor' => 100, 'reporting_amount_minor' => 100, 'category' => 'excursions']);
    $deleted = $factory->create(['amount_minor' => 999999, 'reporting_amount_minor' => 999999]);
    ExpenseSplit::factory()->for($deleted)->for($user)->create(['reporting_amount_owed_minor' => 999999]);
    $deleted->delete();
    $factory->create(['expense_type' => ExpenseType::Personal, 'group_id' => null, 'reporting_amount_minor' => 888888]);
    $otherGroup = Group::factory()->for($user, 'creator')->create(['reporting_currency_code' => $currency->code]);
    $factory->create(['group_id' => $otherGroup->id, 'reporting_amount_minor' => 777777]);
    Settlement::factory()->create([
        'group_id' => $group->id, 'from_user_id' => $user->id, 'to_user_id' => User::factory(),
        'currency_code' => $currency->code, 'reporting_currency_code' => $currency->code,
        'amount_minor' => 1000, 'reporting_amount_minor' => 1000, 'created_by' => $user->id,
    ]);

    $this->withToken($user->createToken('Phone')->plainTextToken)
        ->getJson("/api/v1/groups/{$group->id}/spending")
        ->assertOk()
        ->assertExactJson(['data' => [
            'group_id' => $group->id, 'currency_code' => 'MVR', 'total_minor' => 9392,
            'your_share_minor' => 2871, 'expense_count' => 11,
            'categories' => [
                ['category' => 'food', 'expense_count' => 8, 'total_minor' => 8542],
                ['category' => null, 'expense_count' => 2, 'total_minor' => 750],
                ['category' => 'excursions', 'expense_count' => 1, 'total_minor' => 100],
            ],
        ]]);
});

it('returns zero spending for an empty archived group', function () {
    $currency = Currency::factory()->mvr()->create();
    $user = User::factory()->create(['default_currency_code' => $currency->code]);
    $group = Group::factory()->for($user, 'creator')->create(['reporting_currency_code' => $currency->code, 'archived_at' => now()]);
    GroupMember::factory()->for($group)->for($user)->create();

    $this->withToken($user->createToken('Phone')->plainTextToken)
        ->getJson("/api/v1/groups/{$group->id}/spending")
        ->assertOk()->assertExactJson(['data' => [
            'group_id' => $group->id, 'currency_code' => 'MVR', 'total_minor' => 0,
            'your_share_minor' => 0, 'expense_count' => 0, 'categories' => [],
        ]]);
});

it('hides group spending from outsiders and former members', function (bool $formerMember) {
    $currency = Currency::factory()->mvr()->create();
    $owner = User::factory()->create(['default_currency_code' => $currency->code]);
    $outsider = User::factory()->create(['default_currency_code' => $currency->code]);
    $group = Group::factory()->for($owner, 'creator')->create(['reporting_currency_code' => $currency->code]);
    if ($formerMember) {
        GroupMember::factory()->for($group)->for($outsider, 'user')->create(['left_at' => now()]);
    }

    $this->withToken($outsider->createToken('Phone')->plainTextToken)
        ->getJson("/api/v1/groups/{$group->id}/spending")->assertNotFound();
})->with([false, true]);

it('requires authentication for group spending', function () {
    $this->getJson('/api/v1/groups/1/spending')->assertUnauthorized();
});
