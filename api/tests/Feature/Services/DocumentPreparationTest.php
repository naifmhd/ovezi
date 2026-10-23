<?php

use App\Exceptions\DocumentScanProblem;
use App\Models\ExpenseDocument;
use App\Services\DocumentPreparation;
use Dompdf\Dompdf;
use Illuminate\Support\Facades\Storage;
use Symfony\Component\Process\ExecutableFinder;
use Symfony\Component\Process\Process;

beforeEach(function () {
    foreach (['pdfinfo', 'pdftotext', 'pdftoppm'] as $binary) {
        if (! (new ExecutableFinder)->find($binary)) {
            $this->markTestSkipped('Poppler is required for PDF preparation tests.');
        }
    }
    Storage::fake('receipts');
    config(['filesystems.receipts_disk' => 'receipts']);
});

it('extracts selected embedded PDF text without losing original page references', function () {
    $pdf = new Dompdf;
    $pdf->loadHtml('<p>First page should never be included in this selection.</p><div style="page-break-before:always">Synthetic Harbour Cafe invoice on page two. Dinner 100.00 tax 10.00 grand total 110.00 MVR paid in full.</div>');
    $pdf->render();
    $doc = ExpenseDocument::factory()->create(['mime_type' => 'application/pdf']);
    Storage::disk('receipts')->put($doc->path, $pdf->output());

    $prepared = app(DocumentPreparation::class)->prepare($doc, 2, 2);

    expect($prepared['pages'])->toBe(2);
    expect($prepared['text'])->toContain('Page 2:', 'Dinner 100.00')->not->toContain('First page');
    expect($prepared['file'])->toBeNull();
    expect(fn () => app(DocumentPreparation::class)->prepare($doc, 3, 3))->toThrow(DocumentScanProblem::class);
});

it('renders every selected scanned PDF page within the free OCR file allowance', function () {
    $image = imagecreatetruecolor(600, 800);
    imagefill($image, 0, 0, imagecolorallocate($image, 255, 255, 255));
    imagestring($image, 5, 25, 25, 'Synthetic receipt total MVR 110.00', imagecolorallocate($image, 0, 0, 0));
    ob_start();
    imagepng($image);
    $bytes = ob_get_clean();
    imagedestroy($image);
    $pdf = new Dompdf;
    $page = '<img style="width:300px" src="data:image/png;base64,'.base64_encode($bytes).'">';
    $pdf->loadHtml($page.'<div style="page-break-before:always">'.$page.'</div>');
    $pdf->render();
    $doc = ExpenseDocument::factory()->create(['mime_type' => 'application/pdf']);
    Storage::disk('receipts')->put($doc->path, $pdf->output());

    $prepared = app(DocumentPreparation::class)->prepare($doc, 1, 2);

    expect($prepared['text'])->toBeNull();
    expect($prepared['mime'])->toBe('application/pdf');
    expect(strlen($prepared['file']))->toBeLessThanOrEqual(1000000);
    expect($prepared['file'])->toStartWith('%PDF');
    $path = tempnam(sys_get_temp_dir(), 'ovezi-test-');
    try {
        file_put_contents($path, $prepared['file']);
        $info = (new Process(['pdfinfo', $path]))->mustRun()->getOutput();
        expect($info)->toMatch('/Pages:\s+2/');
    } finally {
        unlink($path);
    }
});
