<?php

namespace App\Services;

use App\Models\Expense;
use App\Models\Group;
use App\Models\ReceiptClaimSession;
use App\Models\User;
use Closure;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Gate;
use Illuminate\Support\Str;

class ReceiptClaims
{
    public function __construct(private ItemSplitCalculator $calculator) {}

    public function create(User $actor, array $data): ReceiptClaimSession
    {
        return DB::transaction(function () use ($actor, $data): ReceiptClaimSession {
            $group = Group::lockForUpdate()->findOrFail($data['group_id']);
            Gate::forUser($actor)->authorize('view', $group);
            abort_if($group->archived_at, 409, 'This group is archived.');
            $members = $this->members($group);
            $keys = $data['participant_keys'];
            abort_unless(count(array_intersect($keys, array_keys($members))) === count($keys), 422, 'Choose current group members for this receipt.');
            $expense = isset($data['expense_id']) ? Expense::findOrFail($data['expense_id']) : null;
            if ($expense) {
                abort_unless($expense->group_id === $group->id, 404);
                Gate::forUser($actor)->authorize('update', $expense);
            }
            $split = $data['item_split'];
            $check = $split;
            foreach ($check['items'] as &$item) {
                if (! $item['weights']) {
                    $item['weights'] = [['key' => $keys[0], 'weight' => 1]];
                }
            }
            unset($item);
            $this->calculator->calculate($check, $data['total_minor'], $keys);
            $identity = $split;
            foreach ($identity['items'] as &$item) {
                unset($item['weights']);
            }
            unset($item);
            $fingerprint = hash('sha256', json_encode([$expense?->id, $expense?->lock_version, $data['label'], $data['currency_code'], $data['total_minor'], $keys, $identity], JSON_THROW_ON_ERROR));
            $existing = ReceiptClaimSession::where('created_by', $actor->id)->where('group_id', $group->id)->where('fingerprint', $fingerprint)->whereNull('closed_at')->where('expires_at', '>', now())->first();
            if ($existing) {
                return $existing;
            }
            abort_if(ReceiptClaimSession::where('created_by', $actor->id)->whereNull('closed_at')->where('expires_at', '>', now())->count() >= 20, 429, 'Close an unused receipt link before creating another.');
            if ($expense) {
                ReceiptClaimSession::where('created_by', $actor->id)->where('expense_id', $expense->id)->whereNull('closed_at')->update(['closed_at' => now()]);
            }
            $token = bin2hex(random_bytes(32));

            return ReceiptClaimSession::create([
                'group_id' => $group->id, 'expense_id' => $expense?->id, 'created_by' => $actor->id,
                'token' => $token, 'token_hash' => hash('sha256', $token), 'fingerprint' => $fingerprint,
                'snapshot' => ['label' => $data['label'], 'currency_code' => $data['currency_code'], 'total_minor' => (int) $data['total_minor'], 'expense_version' => $expense?->lock_version],
                'item_split' => $split, 'participants' => array_map(fn (string $key): array => ['id' => (string) Str::uuid(), 'key' => $key, 'name' => $members[$key], 'credential_hash' => null, 'revision' => 0, 'submitted' => false], $keys),
                'revision' => 1, 'expires_at' => now()->addDay(),
            ]);
        }, 3);
    }

    public function owned(User $actor, ReceiptClaimSession $session): ReceiptClaimSession
    {
        abort_unless($session->created_by === $actor->id, 404);
        Gate::forUser($actor)->authorize('view', $session->group ?? abort(404));

        return $session;
    }

    public function available(ReceiptClaimSession $session): bool
    {
        $group = $session->group;
        if ($session->closed_at || $session->expires_at->isPast() || ! $group || $group->archived_at || ! $session->creator || $session->creator->trashed()) {
            return false;
        }
        $members = $this->members($group);
        $creatorKey = 'user:'.$session->created_by;
        if (! isset($members[$creatorKey])) {
            return false;
        }
        foreach ($session->participants as $person) {
            if (! isset($members[$person['key']])) {
                return false;
            }
        }
        if ($session->expense_id && (! $session->expense || $session->expense->lock_version !== $session->snapshot['expense_version'] || ! $session->creator->can('update', $session->expense))) {
            return false;
        }

        return true;
    }

    public function change(ReceiptClaimSession $candidate, Closure $change): ReceiptClaimSession
    {
        return DB::transaction(function () use ($candidate, $change): ReceiptClaimSession {
            Group::withTrashed()->lockForUpdate()->findOrFail($candidate->group_id);
            $session = ReceiptClaimSession::lockForUpdate()->findOrFail($candidate->id);
            abort_unless($this->available($session), 410, 'This receipt link is closed, expired, or its group or expense has changed. Ask the organizer for a new link.');
            $change($session);
            $session->revision++;
            $session->save();

            return $session;
        }, 3);
    }

    public function close(User $actor, ReceiptClaimSession $candidate, int $revision): ReceiptClaimSession
    {
        $this->owned($actor, $candidate);

        return DB::transaction(function () use ($actor, $candidate, $revision): ReceiptClaimSession {
            Group::withTrashed()->lockForUpdate()->findOrFail($candidate->group_id);
            $session = ReceiptClaimSession::lockForUpdate()->findOrFail($candidate->id);
            $this->owned($actor, $session);
            if ($session->closed_at && $session->revision === $revision + 1) {
                return $session;
            }
            abort_unless($this->available($session), 410, 'This receipt link is no longer available.');
            abort_unless($session->revision === $revision, 409, 'Claims changed. Refresh and review the latest claims before using them.');
            $session->closed_at = now();
            $session->revision++;
            $session->save();

            return $session;
        }, 3);
    }

    public function revoke(User $actor, ReceiptClaimSession $candidate): ReceiptClaimSession
    {
        $this->owned($actor, $candidate);

        return DB::transaction(function () use ($candidate): ReceiptClaimSession {
            Group::withTrashed()->lockForUpdate()->findOrFail($candidate->group_id);
            $session = ReceiptClaimSession::lockForUpdate()->findOrFail($candidate->id);
            if (! $session->closed_at) {
                $session->closed_at = now();
                $session->revision++;
                $session->save();
            }

            return $session;
        }, 3);
    }

    public function reset(User $actor, ReceiptClaimSession $candidate, string $participant): ReceiptClaimSession
    {
        $this->owned($actor, $candidate);

        return $this->change($candidate, function (ReceiptClaimSession $session) use ($participant): void {
            $people = $session->participants;
            $index = array_search($participant, array_column($people, 'id'), true);
            abort_if($index === false, 404);
            $people[$index]['credential_hash'] = null;
            $people[$index]['submitted'] = false;
            $people[$index]['revision']++;
            $split = $session->item_split;
            foreach ($split['items'] as &$item) {
                $item['weights'] = array_values(array_filter($item['weights'], fn (array $weight): bool => $weight['key'] !== $people[$index]['key']));
            }
            $session->participants = $people;
            $session->item_split = $split;
        });
    }

    /** @return array<string, string> */
    private function members(Group $group): array
    {
        return $group->activeMembers()->with(['user', 'placeholder'])->get()->filter(fn ($member): bool => $member->user ? ! $member->user->trashed() : $member->placeholder !== null)->mapWithKeys(fn ($member): array => [$member->user_id ? 'user:'.$member->user_id : 'placeholder:'.$member->placeholder_id => $member->user?->name ?? $member->placeholder->name])->all();
    }
}
