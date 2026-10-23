@extends('layouts.public')
@section('title', 'Choose your receipt items')
@section('description', 'Choose the receipt items you shared. The organizer reviews the final split in Ovezi.')
@section('content')
<style>
    .claim-page { max-width: 560px; margin: 0 auto; padding: 32px 20px 40px; }
    .claim-page h1 { overflow-wrap: anywhere; font-size: clamp(28px, 6vw, 40px); line-height: 1.2; margin: 0 0 12px; }
    .claim-page p { line-height: 1.55; color: var(--muted); }
    .claim-page h2 { font-size: 20px; margin: 32px 0 12px; }
    .claim-total { font-size: 28px; font-weight: 600; margin: 16px 0; font-variant-numeric: tabular-nums; }
    .claim-notice { padding: 16px; background: var(--surface); border: 1px solid var(--line); border-radius: 14px; line-height: 1.5; }
    .claim-notice[role=alert] { margin-bottom: 20px; }
    .claim-page select { width: 100%; min-height: 52px; margin: 10px 0; padding: 12px; font: inherit; background: var(--surface); color: var(--ink); border: 1px solid var(--line); border-radius: 14px; }
    .claim-item { display: flex; align-items: flex-start; gap: 14px; padding: 18px 12px; border-bottom: 1px solid var(--line); cursor: pointer; min-height: 64px; }
    .claim-item:has(input:checked) { background: var(--surface); }
    .claim-item input { margin-top: 4px; width: 24px; height: 24px; flex-shrink: 0; accent-color: var(--link); }
    .claim-item-copy { flex: 1; min-width: 0; overflow-wrap: anywhere; }
    .claim-item small { display: block; margin-top: 6px; color: var(--muted); line-height: 1.5; }
    .claim-amount { display: block; font-weight: 600; margin-top: 6px; font-variant-numeric: tabular-nums; }
    .claim-charge { display: flex; flex-wrap: wrap; justify-content: space-between; gap: 8px; margin: 12px 0; }
    .claim-actions { z-index: 1; position: sticky; bottom: 0; margin-top: 24px; padding: 14px 0 max(14px, env(safe-area-inset-bottom)); background: var(--background); }
    .claim-actions button, .claim-page .email-button { width: 100%; margin-top: 0; }
    .claim-refresh { display: inline-flex; min-height: 48px; align-items: center; color: var(--link); }
    .claim-person { font-weight: 600; }
</style>
<article class="claim-page">
@if (!$receipt)
    <h1>This receipt link has closed</h1>
    <p>It may have expired, the organizer may have closed it, or the group or expense may have changed. Ask the organizer for a new link.</p>
@else
    <h1>{{ $receipt['label'] }}</h1>
    <div class="claim-total">{{ $receipt['total'] }}</div>
    @if (session('status')) <p class="claim-notice" role="status">{{ session('status') }}</p> @endif
    @if ($errors->any()) <p class="claim-notice" role="alert">{{ $errors->first() }}</p> @endif
    @if (!$receipt['person'])
        <h2>Choose your name</h2>
        <p>No account needed. You can edit only your own item selections. The organizer reviews the split before saving the expense.</p>
        <form action="{{ route('receipt-claims.join', ['token' => $token]) }}" method="POST">
            @csrf
            <label for="participant">Your name</label>
            <select id="participant" name="participant" required>
                <option value="">Select your name</option>
                @foreach ($receipt['people'] as $person)
                    <option value="{{ $person['id'] }}" @disabled(!$person['available'])>{{ $person['name'] }}{{ !$person['available'] ? ' · already joined' : '' }}</option>
                @endforeach
            </select>
            <button class="email-button" type="submit">Continue</button>
        </form>
        <p>If your name has already joined on another browser, ask the organizer to reset it.</p>
    @else
        <h2>Choose your items</h2>
        <p class="claim-person">Joining as {{ $receipt['person']['name'] }}</p>
        <p>Select everything you shared. More than one person can select an item. Save your selections when you’re done.</p>
        @if ($receipt['share']) <p class="claim-notice">Your current share: <strong>{{ $receipt['share'] }}</strong>. This can change while others choose their items.</p> @endif
        <form action="{{ route('receipt-claims.items', ['token' => $token]) }}" method="POST">
            @csrf
            <input type="hidden" name="revision" value="{{ $receipt['person']['revision'] }}">
            @foreach ($receipt['items'] as $item)
                <label class="claim-item">
                    <input type="checkbox" name="items[]" value="{{ $item['index'] }}" @checked($item['selected'])>
                    <span class="claim-item-copy">{{ $item['label'] }}<span class="claim-amount">{{ $item['amount'] }}</span><small>{{ $item['owners'] }} {{ $item['owners'] === 1 ? 'person currently shares' : 'people currently share' }} this item</small></span>
                </label>
            @endforeach
            @if ($receipt['charges'])
                <h2>Shared charges and discounts</h2>
                @foreach ($receipt['charges'] as $charge) <div class="claim-charge"><span>{{ $charge['label'] }}</span><strong>{{ $charge['amount'] }}</strong></div> @endforeach
                <p>{{ $receipt['allocation'] === 'equal' ? 'Shared equally among people who have items.' : 'Shared in proportion to each person’s item total.' }} The organizer can adjust the final split.</p>
            @endif
            <div class="claim-actions"><button class="email-button" type="submit">Save my selections</button></div>
        </form>
        <a class="claim-refresh" href="{{ route('receipt-claims.show', ['token' => $token]) }}">Refresh saved claims</a>
        <p>You can update your selections in this browser while the link is open. Choosing items does not make a payment or change group balances.</p>
    @endif
@endif
</article>
@endsection
