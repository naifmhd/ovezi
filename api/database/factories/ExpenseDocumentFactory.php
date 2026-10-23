<?php

namespace Database\Factories;

use App\Models\User;
use Illuminate\Database\Eloquent\Factories\Factory;

class ExpenseDocumentFactory extends Factory
{
    public function definition(): array
    {
        return ['user_id' => User::factory(), 'expense_id' => null, 'path' => 'documents/'.fake()->uuid().'.jpg',
            'filename' => 'receipt.jpg', 'mime_type' => 'image/jpeg', 'bytes' => 1000, 'sha256' => hash('sha256', fake()->uuid()), 'page_count' => 1];
    }
}
