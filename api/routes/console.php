<?php

use App\Jobs\GenerateDueRecurringExpenses;
use App\Jobs\PurgeDeletedExpenses;
use App\Jobs\SendDueLendingReminders;
use App\Jobs\SyncExchangeRates;
use App\Models\ReceiptClaimSession;
use Illuminate\Foundation\Inspiring;
use Illuminate\Support\Facades\Artisan;
use Illuminate\Support\Facades\Schedule;

Artisan::command('inspire', function () {
    $this->comment(Inspiring::quote());
})->purpose('Display an inspiring quote');

Schedule::job(new SyncExchangeRates)
    ->dailyAt('18:15')
    ->onOneServer()
    ->withoutOverlapping(30);

Schedule::job(new PurgeDeletedExpenses)
    ->dailyAt('18:45')
    ->onOneServer()
    ->withoutOverlapping(30);

Schedule::job(new GenerateDueRecurringExpenses)
    ->dailyAt('19:00')
    ->onOneServer()
    ->withoutOverlapping(30);

Schedule::job(new SendDueLendingReminders)->everyMinute()->onOneServer()->withoutOverlapping(30);

Schedule::command('documents:purge-drafts')->hourly()->onOneServer()->withoutOverlapping(30);

Schedule::command('model:prune', ['--model' => [ReceiptClaimSession::class]])->daily()->onOneServer()->withoutOverlapping(30);
