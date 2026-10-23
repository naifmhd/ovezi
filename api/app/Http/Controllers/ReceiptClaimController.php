<?php

namespace App\Http\Controllers;

use App\Models\Currency;
use App\Models\ReceiptClaimSession;
use App\Services\ItemSplitCalculator;
use App\Services\ReceiptClaims;
use Illuminate\Contracts\View\View;
use Illuminate\Http\RedirectResponse;
use Illuminate\Http\Request;
use Illuminate\Http\Response;
use Illuminate\Validation\Rule;
use Illuminate\Validation\ValidationException;

class ReceiptClaimController extends Controller
{
    public function __construct(private ReceiptClaims $claims, private ItemSplitCalculator $calculator) {}

    public function show(Request $request, string $token): View|Response
    {
        $session = $this->find($token);
        if (! $this->claims->available($session)) {
            return response()->view('receipt-claim', ['receipt' => null], 410);
        }
        $people = $session->participants;
        $identity = $this->identity($request, $session);
        $person = $identity ? collect($people)->firstWhere('id', $identity['id']) : null;
        $factor = Currency::whereKey($session->snapshot['currency_code'])->value('minor_unit_factor') ?? 100;
        $digits = (int) round(log10($factor));
        $money = fn (int $minor): string => $session->snapshot['currency_code'].' '.number_format($minor / $factor, $digits);
        $share = null;
        if ($person) {
            try {
                $amounts = $this->calculator->calculate($session->item_split, $session->snapshot['total_minor'], array_column($people, 'key'));
                $share = $money($amounts[$person['key']]);
            } catch (ValidationException) {
                $share = null;
            }
        }
        $receipt = ['label' => $session->snapshot['label'], 'total' => $money($session->snapshot['total_minor']), 'expires' => $session->expires_at->toIso8601String(),
            'people' => array_map(fn (array $p): array => ['id' => $p['id'], 'name' => $p['name'], 'available' => $p['credential_hash'] === null], $people),
            'person' => $person ? ['name' => $person['name'], 'revision' => $person['revision'], 'submitted' => $person['submitted']] : null, 'share' => $share,
            'items' => array_map(fn (array $item, int $index): array => ['index' => $index, 'label' => $item['label'], 'amount' => $money($item['amount_minor']), 'owners' => count($item['weights']), 'selected' => $person && in_array($person['key'], array_column($item['weights'], 'key'), true)], $session->item_split['items'], array_keys($session->item_split['items'])),
            'charges' => array_map(fn (array $row): array => ['label' => $row['label'], 'amount' => $money($row['amount_minor'])], $session->item_split['adjustments']),
            'allocation' => $session->item_split['adjustment_split'],
        ];

        return view('receipt-claim', compact('receipt', 'token'));
    }

    public function join(Request $request, string $token): RedirectResponse
    {
        $data = $request->validate(['participant' => ['required', 'uuid']]);
        $candidate = $this->find($token);
        $existing = $this->identity($request, $candidate);
        abort_if($existing && $existing['id'] !== $data['participant'], 409, 'This browser has already joined as another person.');
        $this->claims->change($candidate, function (ReceiptClaimSession $session) use ($request, $data, $existing): void {
            $people = $session->participants;
            $index = array_search($data['participant'], array_column($people, 'id'), true);
            abort_if($index === false, 422, 'Choose a name from this receipt.');
            if ($existing && $people[$index]['credential_hash'] !== null && hash_equals($people[$index]['credential_hash'], hash('sha256', $existing['credential']))) {
                return;
            }
            abort_if($people[$index]['credential_hash'] !== null, 409, 'This name already joined on another browser. Ask the organizer to reset it if needed.');
            $credential = bin2hex(random_bytes(32));
            $people[$index]['credential_hash'] = hash('sha256', $credential);
            $session->participants = $people;
            $request->session()->put('receipt_claims.'.$session->id, ['id' => $data['participant'], 'credential' => $credential]);
        });

        return to_route('receipt-claims.show', ['token' => $token]);
    }

    public function update(Request $request, string $token): RedirectResponse
    {
        $candidate = $this->find($token);
        $identity = $this->identity($request, $candidate);
        abort_unless($identity, 403, 'Choose your name again. The organizer may have reset your claims.');
        $request->merge(['items' => $request->input('items', [])]);
        $data = $request->validate(['revision' => ['required', 'integer', 'min:0'], 'items' => ['present', 'array', 'max:100'], 'items.*' => ['integer', 'distinct', Rule::in(array_keys($candidate->item_split['items']))]]);
        $this->claims->change($candidate, function (ReceiptClaimSession $session) use ($data, $identity): void {
            $people = $session->participants;
            $index = array_search($identity['id'], array_column($people, 'id'), true);
            abort_if($index === false || $people[$index]['credential_hash'] === null || ! hash_equals($people[$index]['credential_hash'], hash('sha256', $identity['credential'])), 403, 'Your claims were reset. Choose your name again.');
            abort_unless($people[$index]['revision'] === (int) $data['revision'], 409, 'Your selections changed in another tab. Refresh before saving again.');
            $key = $people[$index]['key'];
            $selected = array_map('intval', $data['items']);
            $split = $session->item_split;
            foreach ($split['items'] as $itemIndex => &$item) {
                $weight = collect($item['weights'])->firstWhere('key', $key)['weight'] ?? 1;
                $item['weights'] = array_values(array_filter($item['weights'], fn (array $w): bool => $w['key'] !== $key));
                if (in_array($itemIndex, $selected, true)) {
                    $item['weights'][] = ['key' => $key, 'weight' => $weight];
                }
                usort($item['weights'], fn (array $a, array $b): int => array_search($a['key'], array_column($people, 'key'), true) <=> array_search($b['key'], array_column($people, 'key'), true));
            }
            $people[$index]['revision']++;
            $people[$index]['submitted'] = true;
            $session->participants = $people;
            $session->item_split = $split;
        });

        return to_route('receipt-claims.show', ['token' => $token])->with('status', 'Your selections are saved. You can update them until the organizer closes the link.');
    }

    private function find(string $token): ReceiptClaimSession
    {
        return ReceiptClaimSession::where('token_hash', hash('sha256', $token))->firstOrFail();
    }

    private function identity(Request $request, ReceiptClaimSession $session): ?array
    {
        $identity = $request->session()->get('receipt_claims.'.$session->id);
        if (! is_array($identity) || ! isset($identity['id'], $identity['credential'])) {
            return null;
        }
        $person = collect($session->participants)->firstWhere('id', $identity['id']);

        return $person && $person['credential_hash'] !== null && hash_equals($person['credential_hash'], hash('sha256', $identity['credential'])) ? $identity : null;
    }
}
