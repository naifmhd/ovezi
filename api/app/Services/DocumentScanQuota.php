<?php

namespace App\Services;

use App\Exceptions\DocumentScanProblem;
use Illuminate\Http\Client\Response;
use Illuminate\Support\Facades\DB;

class DocumentScanQuota
{
    /** Reserves quota before dispatch; failed provider calls still consume their reservation. */
    public function reserve(string $provider, int $tokens = 0): array
    {
        $now = now()->utc();
        $windows = $provider === 'ocr' ? [
            ['ocr:day:'.$now->format('Ymd'), 1, 450, $now->copy()->addDay()->startOfDay()],
            ['ocr:month:'.$now->format('Ym'), 1, 24000, $now->copy()->addMonth()->startOfMonth()],
        ] : [
            ['groq:minute:'.$now->format('YmdHi'), $tokens, config('document_scanning.groq_minute_tokens'), $now->copy()->addMinute()->startOfMinute()],
            ['groq:day:'.$now->format('Ymd'), $tokens, config('document_scanning.groq_daily_tokens'), $now->copy()->addDay()->startOfDay()],
            ['groq:requests:'.$now->format('Ymd'), 1, 900, $now->copy()->addDay()->startOfDay()],
        ];

        return DB::transaction(function () use ($windows, $provider): array {
            $cooldown = DB::table('document_scan_quotas')->where('bucket', $provider.':cooldown')->lockForUpdate()->first();
            if ($cooldown && now()->lt($cooldown->expires_at)) {
                throw new DocumentScanProblem('quota', 'Shared free scan capacity is currently full. Retry later or continue manually.', max(60, (int) now()->diffInSeconds($cooldown->expires_at, false)));
            }
            $rows = [];
            foreach ($windows as [$key, $amount, $limit, $expires]) {
                DB::table('document_scan_quotas')->insertOrIgnore(['bucket' => $key, 'used' => 0, 'expires_at' => $expires]);
            }
            // Lock all buckets in a stable order so separate workers cannot overspend.
            $locked = DB::table('document_scan_quotas')->whereIn('bucket', array_column($windows, 0))->orderBy('bucket')->lockForUpdate()->get()->keyBy('bucket');
            foreach ($windows as [$key, $amount, $limit, $expires]) {
                if ($locked[$key]->used + $amount > $limit) {
                    throw new DocumentScanProblem('quota', 'Shared free scan capacity is currently full. Retry later or continue manually.', max(60, (int) now()->diffInSeconds($expires, false)));
                }
                $rows[] = [$key, $amount];
            }
            foreach ($rows as [$key, $amount]) {
                DB::table('document_scan_quotas')->where('bucket', $key)->increment('used', $amount);
            }

            return array_column($windows, 0);
        }, 3);
    }

    public function observe(string $provider, Response $response, int $minimumTokens = 0): void
    {
        $seconds = 0;
        if ($response->status() === 429 || $response->serverError()) {
            $retry = $response->header('retry-after');
            $seconds = is_numeric($retry) ? (int) $retry : ((strtotime($retry ?? '') ?: time()) - time());
            $seconds = min(86400, max(60, $seconds));
        } elseif ($provider === 'groq') {
            foreach (['tokens' => $minimumTokens, 'requests' => 1] as $resource => $minimum) {
                $remaining = $response->header('x-ratelimit-remaining-'.$resource);
                if ($remaining !== null && is_numeric($remaining) && (float) $remaining < $minimum) {
                    $reset = $response->header('x-ratelimit-reset-'.$resource) ?? '';
                    preg_match_all('/([\d.]+)(ms|s|m|h)/', $reset, $parts, PREG_SET_ORDER);
                    $delay = 0;
                    foreach ($parts as $part) {
                        $delay += (float) $part[1] * match ($part[2]) {
                            'h' => 3600, 'm' => 60, 'ms' => 0.001, default => 1
                        };
                    }
                    $seconds = max($seconds, min(86400, max(1, (int) ceil($delay ?: 60))));
                }
            }
        }
        if ($seconds > 0) {
            DB::transaction(function () use ($provider, $seconds): void {
                $key = $provider.':cooldown';
                $until = now()->addSeconds($seconds);
                DB::table('document_scan_quotas')->insertOrIgnore(['bucket' => $key, 'used' => 0, 'expires_at' => $until]);
                $row = DB::table('document_scan_quotas')->where('bucket', $key)->lockForUpdate()->first();
                if ($until->gt($row->expires_at)) {
                    DB::table('document_scan_quotas')->where('bucket', $key)->update(['expires_at' => $until]);
                }
            }, 3);
        }
    }

    public function reconcile(array $buckets, int $reserved, int $actual): void
    {
        // Settle only this completed reservation, including when a response crosses a window.
        $difference = max(0, $actual) - $reserved;
        DB::transaction(function () use ($buckets, $difference): void {
            $rows = DB::table('document_scan_quotas')->whereIn('bucket', $buckets)
                ->where('bucket', 'not like', 'groq:requests:%')->orderBy('bucket')->lockForUpdate()->get();
            foreach ($rows as $row) {
                DB::table('document_scan_quotas')->where('bucket', $row->bucket)->update(['used' => max(0, $row->used + $difference)]);
            }
        }, 3);
    }
}
