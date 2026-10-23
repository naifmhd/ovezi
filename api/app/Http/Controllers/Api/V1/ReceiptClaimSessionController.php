<?php

namespace App\Http\Controllers\Api\V1;

use App\Http\Controllers\Controller;
use App\Http\Requests\Api\V1\StoreReceiptClaimSessionRequest;
use App\Http\Resources\Api\V1\ReceiptClaimSessionResource;
use App\Models\ReceiptClaimSession;
use App\Services\ReceiptClaims;
use Illuminate\Http\Request;

class ReceiptClaimSessionController extends Controller
{
    public function __construct(private ReceiptClaims $claims) {}

    public function store(StoreReceiptClaimSessionRequest $request): ReceiptClaimSessionResource
    {
        return new ReceiptClaimSessionResource($this->claims->create($request->user(), $request->validated()));
    }

    public function show(Request $request, ReceiptClaimSession $receiptClaimSession): ReceiptClaimSessionResource
    {
        $session = $this->claims->owned($request->user(), $receiptClaimSession);
        if (! $session->closed_at && ! $this->claims->available($session)) {
            $session->expires_at = now()->subSecond();
        }

        return new ReceiptClaimSessionResource($session);
    }

    public function close(Request $request, ReceiptClaimSession $receiptClaimSession): ReceiptClaimSessionResource
    {
        $data = $request->validate(['revision' => ['required', 'integer', 'min:1']]);

        return new ReceiptClaimSessionResource($this->claims->close($request->user(), $receiptClaimSession, $data['revision']));
    }

    public function destroy(Request $request, ReceiptClaimSession $receiptClaimSession): ReceiptClaimSessionResource
    {
        return new ReceiptClaimSessionResource($this->claims->revoke($request->user(), $receiptClaimSession));
    }

    public function reset(Request $request, ReceiptClaimSession $receiptClaimSession, string $participant): ReceiptClaimSessionResource
    {
        return new ReceiptClaimSessionResource($this->claims->reset($request->user(), $receiptClaimSession, $participant));
    }
}
