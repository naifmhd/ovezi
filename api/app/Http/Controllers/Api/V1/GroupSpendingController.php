<?php

namespace App\Http\Controllers\Api\V1;

use App\Http\Controllers\Controller;
use App\Models\ExpenseSplit;
use App\Models\Group;
use Illuminate\Database\Eloquent\Builder;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Gate;

class GroupSpendingController extends Controller
{
    /**
     * Handle the incoming request.
     */
    public function __invoke(Request $request, Group $group): JsonResponse
    {
        Gate::authorize('view', $group);

        $categories = $group->expenses()
            ->selectRaw("LOWER(TRIM(COALESCE(category, ''))) as category_key, COUNT(*) as expense_count, SUM(reporting_amount_minor) as total_minor")
            ->groupByRaw("LOWER(TRIM(COALESCE(category, '')))")
            ->orderByDesc('total_minor')
            ->orderBy('category_key')
            ->toBase()->get()
            ->map(fn ($row): array => [
                'category' => $row->category_key === '' ? null : $row->category_key,
                'expense_count' => (int) $row->expense_count,
                'total_minor' => (int) $row->total_minor,
            ]);

        $userId = $request->user()->id;
        $share = ExpenseSplit::query()
            ->whereHas('expense', fn (Builder $query) => $query->where('group_id', $group->id))
            ->where(fn (Builder $query) => $query->where('user_id', $userId)
                ->orWhereHas('placeholder', fn (Builder $query) => $query->where('claimed_by', $userId)))
            ->sum('reporting_amount_owed_minor');

        return response()->json(['data' => [
            'group_id' => $group->id,
            'currency_code' => $group->reporting_currency_code,
            'total_minor' => (int) $categories->sum('total_minor'),
            'your_share_minor' => (int) $share,
            'expense_count' => (int) $categories->sum('expense_count'),
            'categories' => $categories,
        ]]);
    }
}
