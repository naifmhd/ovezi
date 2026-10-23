<?php

namespace Database\Factories;

use App\Models\Group;
use App\Models\GroupMember;
use App\Models\ReceiptClaimSession;
use App\Models\User;
use Illuminate\Database\Eloquent\Factories\Factory;
use Illuminate\Support\Str;

/** @extends Factory<ReceiptClaimSession> */
class ReceiptClaimSessionFactory extends Factory
{
    public function definition(): array
    {
        $token = bin2hex(random_bytes(32));

        return [
            'group_id' => Group::factory(),
            'created_by' => fn (array $attributes): int => Group::findOrFail($attributes['group_id'])->created_by,
            'token' => $token, 'token_hash' => hash('sha256', $token), 'fingerprint' => hash('sha256', Str::uuid()),
            'snapshot' => ['label' => 'Synthetic receipt', 'currency_code' => 'MVR', 'total_minor' => 1000, 'expense_version' => null],
            'item_split' => ['currency_code' => 'MVR', 'items' => [['label' => 'Dinner', 'quantity' => '1', 'amount_minor' => 1000, 'weights' => []]], 'adjustments' => [], 'adjustment_split' => 'proportional'],
            'participants' => [], 'revision' => 1, 'expires_at' => now()->addDay(),
        ];
    }

    public function configure(): static
    {
        return $this->afterCreating(function (ReceiptClaimSession $session): void {
            if ($session->participants) {
                return;
            }
            $owner = User::findOrFail($session->created_by);
            $guest = User::factory()->create();
            foreach ([$owner, $guest] as $person) {
                GroupMember::firstOrCreate(['group_id' => $session->group_id, 'user_id' => $person->id], ['role' => 'member', 'joined_at' => now()]);
            }
            $session->update(['participants' => array_map(fn (User $person): array => ['id' => (string) Str::uuid(), 'key' => 'user:'.$person->id, 'name' => $person->name, 'credential_hash' => null, 'revision' => 0, 'submitted' => false], [$owner, $guest])]);
        });
    }
}
