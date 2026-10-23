<?php

namespace App\Exceptions;

use RuntimeException;

class DocumentScanProblem extends RuntimeException
{
    public function __construct(public string $kind, string $message, public int $retryAfter = 0)
    {
        parent::__construct($message);
    }
}
