/**
 * Reads a JPEG's EXIF orientation (1-8) and removes its EXIF and XMP metadata,
 * which can include where a photo was taken. The picture data is untouched.
 */
export function cleanJpeg(bytes: Uint8Array): { bytes: Uint8Array; orientation: number } {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const parts = [bytes.subarray(0, 2)];
  let orientation = 1;
  let pos = 2;
  while (pos + 4 <= bytes.length && bytes[pos] === 0xff) {
    const marker = bytes[pos + 1];
    if (marker === 0xff) {
      pos++; // padding
      continue;
    }
    if (marker === 0xda) break; // the picture itself starts here
    const end = pos + 2 + view.getUint16(pos + 2);
    if (marker === 0xe1) orientation = exifOrientation(bytes.subarray(pos + 4, end)) ?? orientation;
    else parts.push(bytes.subarray(pos, end));
    pos = end;
  }
  parts.push(bytes.subarray(pos));

  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return { bytes: out, orientation };
}

function exifOrientation(data: Uint8Array): number | undefined {
  if (data.length < 14 || String.fromCharCode(...data.subarray(0, 4)) !== 'Exif') return undefined;
  const tiff = new DataView(data.buffer, data.byteOffset + 6, data.byteLength - 6);
  const little = tiff.getUint16(0) === 0x4949;
  try {
    const start = tiff.getUint32(4, little);
    const count = tiff.getUint16(start, little);
    for (let i = 0; i < count; i++) {
      const entry = start + 2 + i * 12;
      if (tiff.getUint16(entry, little) === 0x0112) {
        const value = tiff.getUint16(entry + 8, little);
        return value >= 1 && value <= 8 ? value : undefined;
      }
    }
  } catch {
    // Damaged EXIF: treat it as missing.
  }
  return undefined;
}
