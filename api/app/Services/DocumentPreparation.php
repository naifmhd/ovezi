<?php

namespace App\Services;

use App\Exceptions\DocumentScanProblem;
use App\Models\ExpenseDocument;
use Dompdf\Dompdf;
use Dompdf\Options;
use Illuminate\Support\Facades\Storage;
use Symfony\Component\Process\Process;

class DocumentPreparation
{
    private function problem(string $message): never
    {
        throw new DocumentScanProblem('document', $message);
    }

    /** @return array{pages:int, text:?string, file:?string, mime:?string} */
    public function prepare(ExpenseDocument $document, int $first, int $last): array
    {
        $disk = Storage::disk(config('filesystems.receipts_disk'));
        if (! $disk->exists($document->path)) {
            $this->problem('This document is no longer available. Upload it again.');
        }
        $bytes = $disk->get($document->path);
        if (strlen($bytes) > config('document_scanning.max_bytes')) {
            $this->problem('This file is too large to scan.');
        }
        $mime = (new \finfo(FILEINFO_MIME_TYPE))->buffer($bytes);
        if ($mime === 'application/pdf') {
            return $this->pdf($bytes, $first, $last);
        }
        if ($first !== 1 || $last !== 1) {
            $this->problem('An image contains one page.');
        }

        return ['pages' => 1, 'text' => null, 'file' => $this->image($bytes), 'mime' => 'image/jpeg'];
    }

    private function image(string $bytes): string
    {
        $size = @getimagesizefromstring($bytes);
        if (! $size && in_array((new \finfo(FILEINFO_MIME_TYPE))->buffer($bytes), ['image/heic', 'image/heif'], true)) {
            $input = tempnam(sys_get_temp_dir(), 'ovezi-heic-');
            $output = $input.'.jpg';
            try {
                file_put_contents($input, $bytes);
                $this->run([config('document_scanning.magick'), '-limit', 'memory', '64MiB', '-limit', 'map', '64MiB', $input.'[0]', '-auto-orient', '-resize', '2000x2000>', $output]);
                $bytes = file_get_contents($output);
                $size = @getimagesizefromstring($bytes);
            } finally {
                @unlink($input);
                @unlink($output);
            }
        }
        if (! $size || config('document_scanning.max_pixels') < $size[0] * $size[1]) {
            $this->problem('Choose a readable image under 16 megapixels, or crop it before scanning.');
        }
        $image = @imagecreatefromstring($bytes);
        if (! $image) {
            $this->problem('This image could not be read. Try a JPEG or PNG photo.');
        }
        try {
            $exif = null;
            if (($size['mime'] ?? '') === 'image/jpeg') {
                $stream = fopen('php://temp', 'r+');
                fwrite($stream, $bytes);
                rewind($stream);
                try {
                    $exif = @exif_read_data($stream);
                } finally {
                    fclose($stream);
                }
            }
            $orientation = (int) ($exif['Orientation'] ?? 1);
            if (in_array($orientation, [2, 4, 5, 7], true)) {
                imageflip($image, IMG_FLIP_HORIZONTAL);
            }
            $angle = match ($orientation) {
                3, 4 => 180, 5, 6 => -90, 7, 8 => 90, default => 0
            };
            if ($angle !== 0) {
                $rotated = imagerotate($image, $angle, 0);
                imagedestroy($image);
                $image = $rotated;
            }
            $ratio = min(1, 2000 / max(imagesx($image), imagesy($image)));
            $scaled = imagescale($image, max(1, (int) (imagesx($image) * $ratio)), max(1, (int) (imagesy($image) * $ratio)));
            $opaque = imagecreatetruecolor(imagesx($scaled), imagesy($scaled));
            imagefill($opaque, 0, 0, imagecolorallocate($opaque, 255, 255, 255));
            imagecopy($opaque, $scaled, 0, 0, 0, 0, imagesx($scaled), imagesy($scaled));
            imagedestroy($scaled);
            $scaled = $opaque;
            try {
                foreach ([90, 80, 70] as $quality) {
                    ob_start();
                    imagejpeg($scaled, null, $quality);
                    $encoded = ob_get_clean();
                    if (strlen($encoded) <= config('document_scanning.ocr_max_bytes')) {
                        return $encoded;
                    }
                }
            } finally {
                imagedestroy($scaled);
            }
        } finally {
            imagedestroy($image);
        }
        $this->problem('The scan copy exceeds the free OCR limit. Crop or retake it; the original stays attached.');
    }

    private function pdf(string $bytes, int $first, int $last): array
    {
        $path = tempnam(sys_get_temp_dir(), 'ovezi-pdf-');
        $textPath = $path.'.txt';
        try {
            file_put_contents($path, $bytes);
            $info = $this->run([config('document_scanning.pdfinfo'), $path]);
            if (preg_match('/Encrypted:\s+yes/i', $info)) {
                $this->problem('Password-protected PDFs cannot be scanned. Upload an unlocked copy.');
            }
            if (! preg_match('/Pages:\s+(\d+)/', $info, $matches)) {
                $this->problem('This PDF could not be read.');
            }
            $pages = (int) $matches[1];
            if ($first < 1 || $last > $pages || $last < $first || $last - $first + 1 > 3) {
                $this->problem('Choose up to three existing pages to scan.');
            }
            $this->run([config('document_scanning.pdftotext'), '-f', (string) $first, '-l', (string) $last, '-layout', '-enc', 'UTF-8', $path, $textPath]);
            if (filesize($textPath) > 100000) {
                $this->problem('Choose fewer pages; this document contains too much text for a free scan.');
            }
            $text = rtrim(file_get_contents($textPath), "\f\r\n");
            $textPages = explode("\f", $text);
            // A hybrid PDF must not skip image-only pages just because another page has text.
            if (count($textPages) === $last - $first + 1 && collect($textPages)->every(fn ($page) => mb_strlen(preg_replace('/\s+/u', '', $page)) >= 50)) {
                return ['pages' => $pages, 'text' => collect($textPages)->map(fn ($page, $index) => 'Page '.($first + $index).":\n".$page)->implode("\n\n"), 'file' => null, 'mime' => null];
            }
            // Preserve the selected page range in a bounded image-only PDF sent to OCR.
            $images = [];
            try {
                $sizeInfo = $this->run([config('document_scanning.pdfinfo'), '-f', (string) $first, '-l', (string) $last, '-box', $path]);
                if (preg_match_all('/(?:size:|Page size:)\s+([\d.]+) x ([\d.]+)/', $sizeInfo, $sizes, PREG_SET_ORDER)) {
                    foreach ($sizes as $size) {
                        if ((float) $size[1] > 2000 || (float) $size[2] > 2000) {
                            $this->problem('The PDF pages are too large. Export a standard-sized copy.');
                        }
                    }
                }
                for ($page = $first; $page <= $last; $page++) {
                    $prefix = $path.'-'.$page;
                    $this->run([config('document_scanning.pdftoppm'), '-f', (string) $page, '-l', (string) $page, '-singlefile', '-scale-to', '1800', '-jpeg', $path, $prefix]);
                    $images[] = file_get_contents($prefix.'.jpg');
                    @unlink($prefix.'.jpg');
                }
                $pdf = new Dompdf;
                $pdf->setOptions(new Options(['isRemoteEnabled' => false]));
                $html = '<style>@page{margin:0} img{width:100%;height:100%;object-fit:contain} .page{page-break-after:always}</style>';
                foreach ($images as $index => $image) {
                    $html .= '<div'.($index < count($images) - 1 ? ' class="page"' : '').'><img src="data:image/jpeg;base64,'.base64_encode($image).'" /></div>';
                }
                $pdf->loadHtml($html);
                $pdf->setPaper('A4');
                $pdf->render();
                $encoded = $pdf->output();
                if (strlen($encoded) > config('document_scanning.ocr_max_bytes')) {
                    $this->problem('Select fewer pages or a smaller scan copy to fit free OCR.');
                }

                return ['pages' => $pages, 'text' => null, 'file' => $encoded, 'mime' => 'application/pdf'];
            } finally {
                foreach (glob($path.'-*.jpg') as $image) {
                    @unlink($image);
                }
            }
        } finally {
            @unlink($path);
            @unlink($textPath);
        }
    }

    private function run(array $arguments): string
    {
        try {
            $process = new Process($arguments);
            $process->setTimeout(20);
            $process->mustRun();

            return $process->getOutput();
        } catch (\Throwable) {
            $this->problem('Document conversion is unavailable or the file cannot be read. Try photos or manual entry.');
        }
    }
}
