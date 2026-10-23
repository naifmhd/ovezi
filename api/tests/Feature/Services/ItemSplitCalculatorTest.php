<?php

use App\Services\ItemSplitCalculator;
use Illuminate\Validation\ValidationException;

it('allocates items and shared adjustments in exact minor units', function () {
    $input = ['items' => [
        ['label' => 'Dinner', 'amount_minor' => 6000, 'weights' => [['key' => 'a', 'weight' => 1]]],
        ['label' => 'Lunch', 'amount_minor' => 4000, 'weights' => [['key' => 'b', 'weight' => 1]]],
    ], 'adjustments' => [['label' => 'Tax', 'amount_minor' => 1000], ['label' => 'Service', 'amount_minor' => 500], ['label' => 'Discount', 'amount_minor' => -500]], 'adjustment_split' => 'proportional'];

    expect(app(ItemSplitCalculator::class)->calculate($input, 11000, ['a', 'b', 'payer']))->toBe(['a' => 6600, 'b' => 4400, 'payer' => 0]);
});

it('keeps rounding deterministic for shared units and equal adjustments', function () {
    $input = ['items' => [['label' => 'Shared', 'amount_minor' => 101, 'weights' => [['key' => 'a', 'weight' => 1], ['key' => 'b', 'weight' => 2]]]],
        'adjustments' => [['label' => 'Tip', 'amount_minor' => 3]], 'adjustment_split' => 'equal'];

    expect(app(ItemSplitCalculator::class)->calculate($input, 104, ['a', 'b']))->toBe(['a' => 36, 'b' => 68]);
});

it('rejects missing assignments and nonreconciling totals', function (array $weights, int $total) {
    $input = ['items' => [['label' => 'Item', 'amount_minor' => 100, 'weights' => $weights]], 'adjustments' => [], 'adjustment_split' => 'proportional'];

    expect(fn () => app(ItemSplitCalculator::class)->calculate($input, $total, ['a']))->toThrow(ValidationException::class);
})->with([[[], 100], [[['key' => 'outsider', 'weight' => 1]], 100], [[['key' => 'a', 'weight' => 1]], 99], [[['key' => 'a', 'weight' => 1], ['key' => 'a', 'weight' => 1]], 100]]);
