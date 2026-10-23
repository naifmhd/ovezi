<?php

namespace Database\Factories;

use App\Models\ExpenseDocument;
use App\Models\User;
use Illuminate\Database\Eloquent\Factories\Factory;

class DocumentScanFactory extends Factory
{
    public function definition(): array
    {
        return ['expense_document_id' => ExpenseDocument::factory(), 'user_id' => User::factory(), 'status' => 'queued'];
    }
}
