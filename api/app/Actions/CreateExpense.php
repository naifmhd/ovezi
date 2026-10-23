<?php

namespace App\Actions;

use App\Exceptions\InvalidSplit;
use App\ExpenseType;
use App\Jobs\SendExpenseCreatedPushNotifications;
use App\Models\ActivityLog;
use App\Models\Currency;
use App\Models\Expense;
use App\Models\Group;
use App\Models\Placeholder;
use App\Models\User;
use App\Services\ExchangeRateResolver;
use App\Services\ExpenseAllocation;
use App\Services\ExpenseDocuments;
use App\Services\MoneyConverter;
use App\SplitType;
use Carbon\CarbonImmutable;
use Illuminate\Support\Facades\DB;
use Illuminate\Validation\ValidationException;

class CreateExpense
{
    public function __construct(
        private readonly ExpenseAllocation $expenseAllocation,
        private readonly ExchangeRateResolver $exchangeRateResolver,
        private readonly MoneyConverter $moneyConverter,
    ) {}

    /**
     * @param array{
     *     expense_type: ExpenseType,
     *     group?: Group|null,
     *     payer_user_id?: int|null,
     *     payer_placeholder_id?: int|null,
     *     amount_minor: int,
     *     currency_code: string,
     *     description: string,
     *     category?: string|null,
     *     receipt_image_path?: string|null,
     *     occurred_at: CarbonImmutable,
     *     split_type?: SplitType,
     *     participants?: list<array{user_id?: int|null, placeholder_id?: int|null, value?: int, included_in_split?: bool, amount_paid_minor?: int|null}>,
     *     expense_rate?: string|null
     * } $data
     */
    public function execute(User $creator, array $data): Expense
    {
        return DB::transaction(function () use ($creator, $data): Expense {
            $documents = app(ExpenseDocuments::class);
            $data = $documents->prepare($creator, null, $data);
            $expense = $this->persist($creator, $data);
            $documents->attach($expense, $data);

            return $expense;
        }, 3);
    }

    private function persist(User $creator, array $data): Expense
    {
        if ($data['amount_minor'] <= 0) {
            throw ValidationException::withMessages(['amount_minor' => 'The expense amount must be greater than zero.']);
        }

        $expenseType = $data['expense_type'];
        $group = $data['group'] ?? null;
        $payerUserId = $data['payer_user_id'] ?? null;
        $payerPlaceholderId = $data['payer_placeholder_id'] ?? null;
        $participants = $data['participants'] ?? [];

        $this->validateContext(
            $creator,
            $expenseType,
            $group,
            $payerUserId,
            $payerPlaceholderId,
            $participants,
        );

        $baseCurrency = Currency::query()->findOrFail($data['currency_code']);
        $reportingCurrencyCode = $group?->reporting_currency_code ?? $creator->default_currency_code;

        if ($reportingCurrencyCode === null) {
            throw ValidationException::withMessages([
                'currency_code' => 'A default reporting currency must be configured.',
            ]);
        }

        $reportingCurrency = Currency::query()->findOrFail($reportingCurrencyCode);
        $resolvedRate = $this->exchangeRateResolver->resolve(
            $baseCurrency->code,
            $reportingCurrency->code,
            $data['occurred_at'],
            $group,
            $data['expense_rate'] ?? null,
        );
        $reportingAmountMinor = $resolvedRate->rate === null
            ? $data['amount_minor']
            : $this->moneyConverter->convert(
                $data['amount_minor'],
                $baseCurrency->minor_unit_factor,
                $reportingCurrency->minor_unit_factor,
                $resolvedRate->rate,
            );

        $splitType = $data['split_type'] ?? SplitType::Equal;
        $splitRows = $expenseType === ExpenseType::Personal ? [] : $this->expenseAllocation->calculate(
            $data['amount_minor'], $reportingAmountMinor, $splitType, $participants, $payerUserId, $payerPlaceholderId,
        );

        $expense = DB::transaction(function () use (
            $creator,
            $data,
            $expenseType,
            $group,
            $payerUserId,
            $payerPlaceholderId,
            $reportingCurrency,
            $reportingAmountMinor,
            $resolvedRate,
            $splitRows,
        ): Expense {
            $expense = Expense::query()->create([
                'expense_type' => $expenseType,
                'group_id' => $group?->id,
                'payer_user_id' => $payerUserId,
                'payer_placeholder_id' => $payerPlaceholderId,
                'amount_minor' => $data['amount_minor'],
                'currency_code' => $data['currency_code'],
                'reporting_amount_minor' => $reportingAmountMinor,
                'reporting_currency_code' => $reportingCurrency->code,
                'exchange_rate' => $resolvedRate->rate,
                'exchange_rate_source' => $resolvedRate->source,
                'exchange_rate_effective_date' => $resolvedRate->effectiveDate,
                'description' => $data['description'],
                'category' => $data['category'] ?? null,
                'item_split' => $data['item_split'] ?? null,
                'receipt_image_path' => $data['receipt_image_path'] ?? null,
                'occurred_at' => $data['occurred_at'],
                'created_by' => $creator->id,
            ]);

            foreach ($splitRows as $splitRow) {
                $expense->splits()->create($splitRow);
            }

            ActivityLog::query()->create([
                'group_id' => $group?->id,
                'actor_id' => $creator->id,
                'subject_type' => $expense->getMorphClass(),
                'subject_id' => $expense->id,
                'event' => 'expense.created',
                'metadata' => [
                    'exchange_rate' => $resolvedRate->rate,
                    'exchange_rate_source' => $resolvedRate->source->value,
                ],
            ]);

            return $expense->load('splits');
        });

        if ($expenseType !== ExpenseType::Personal) {
            SendExpenseCreatedPushNotifications::dispatch($expense->id)->afterCommit();
        }

        return $expense;
    }

    /**
     * @param  list<array{user_id?: int|null, placeholder_id?: int|null, value?: int, included_in_split?: bool, amount_paid_minor?: int|null}>  $participants
     */
    private function validateContext(
        User $creator,
        ExpenseType $expenseType,
        ?Group $group,
        ?int $payerUserId,
        ?int $payerPlaceholderId,
        array $participants,
    ): void {
        $this->participantKey($payerUserId, $payerPlaceholderId);
        $userIds = collect($participants)->pluck('user_id')->push($payerUserId)->filter()->unique();
        if (User::query()->whereIn('id', $userIds)->count() !== $userIds->count()) {
            throw ValidationException::withMessages(['participants' => 'A participant has deleted their account. Review the split before saving.']);
        }

        if ($expenseType === ExpenseType::Personal) {
            if ($group !== null || $payerUserId !== $creator->id || $payerPlaceholderId !== null || $participants !== []) {
                throw ValidationException::withMessages([
                    'expense_type' => 'A personal expense must be paid by its creator and cannot contain splits.',
                ]);
            }

            return;
        }

        if ($participants === []) {
            throw new InvalidSplit('At least one split participant is required.');
        }

        if ($expenseType === ExpenseType::Group) {
            if ($group === null || $group->archived_at !== null) {
                throw ValidationException::withMessages(['group' => 'An active group is required.']);
            }

            $activeMembers = $group->members()->whereNull('left_at')->get();
            $allowedKeys = $activeMembers->mapWithKeys(fn ($member): array => [
                $this->participantKey($member->user_id, $member->placeholder_id) => true,
            ]);

            if (! $allowedKeys->has("user:{$creator->id}")) {
                throw ValidationException::withMessages(['group' => 'The creator must be an active group member.']);
            }

            $requestedKeys = array_map(fn (array $participant): string => $this->participantKey(
                $participant['user_id'] ?? null,
                $participant['placeholder_id'] ?? null,
            ), $participants);
            $requestedKeys[] = $this->participantKey($payerUserId, $payerPlaceholderId);

            foreach ($requestedKeys as $requestedKey) {
                if (! $allowedKeys->has($requestedKey)) {
                    throw ValidationException::withMessages(['participants' => 'Every participant must be an active group member.']);
                }
            }

            return;
        }

        if ($group !== null) {
            throw ValidationException::withMessages(['group' => 'Direct expenses cannot belong to a group.']);
        }

        $participants[] = ['user_id' => $payerUserId, 'placeholder_id' => $payerPlaceholderId];

        foreach ($participants as $participant) {
            $participantUserId = $participant['user_id'] ?? null;
            $placeholderId = $participant['placeholder_id'] ?? null;

            if ($participantUserId !== null
                && $participantUserId !== $creator->id
                && ! $creator->isFriendsWith($participantUserId)) {
                throw ValidationException::withMessages([
                    'participants' => 'Registered participants in a direct expense must be accepted friends.',
                ]);
            }

            if ($placeholderId !== null && ! Placeholder::query()
                ->whereKey($placeholderId)
                ->where('created_by', $creator->id)
                ->exists()) {
                throw ValidationException::withMessages(['participants' => 'A placeholder must belong to the expense creator.']);
            }
        }
    }

    private function participantKey(?int $userId, ?int $placeholderId): string
    {
        if (($userId === null) === ($placeholderId === null)) {
            throw ValidationException::withMessages([
                'participants' => 'A participant must reference exactly one user or placeholder.',
            ]);
        }

        return $userId !== null ? "user:{$userId}" : "placeholder:{$placeholderId}";
    }
}
