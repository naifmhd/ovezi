<?php

return [
    'enabled' => env('DOCUMENT_SCANNING_ENABLED', true),
    'ocr_key' => env('OCR_SPACE_API_KEY'),
    'groq_key' => env('GROQ_API_KEY'),
    'max_documents' => 5,
    'max_bytes' => 10 * 1024 * 1024,
    'ocr_max_bytes' => 1000000,
    'max_pages' => 3,
    'max_pixels' => 16000000,
    'max_text_bytes' => 10000,
    'output_tokens' => 3500,
    'user_monthly_pages' => (int) env('DOCUMENT_SCAN_MONTHLY_PAGES', 20),
    'groq_daily_tokens' => (int) env('DOCUMENT_SCAN_DAILY_TOKENS', 190000),
    'groq_minute_tokens' => 7500,
    'pdfinfo' => env('PDFINFO_BINARY', 'pdfinfo'),
    'pdftotext' => env('PDFTOTEXT_BINARY', 'pdftotext'),
    'pdftoppm' => env('PDFTOPPM_BINARY', 'pdftoppm'),
    'magick' => env('IMAGEMAGICK_BINARY', 'magick'),
];
