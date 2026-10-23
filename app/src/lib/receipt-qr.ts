import makeQrCode from 'qrcode-generator';

/** Generate locally: receipt links are never sent to an external QR service. */
export function receiptQrDataUrl(url: string): string {
  const qr = makeQrCode(0, 'M');
  qr.addData(url, 'Byte');
  qr.make();
  return qr.createDataURL(6, 24);
}
