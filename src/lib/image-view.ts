import { CanvasBlocked, canReadCanvas } from './canvas';
import { cleanJpeg } from './jpeg';
import type { ImageSource } from './types';

const THUMB_SIZE = 420;
const ROTATE: Record<number, ImageSource['rotate']> = { 1: 0, 3: 180, 6: 90, 8: 270 };

export function isImage(file: File): boolean {
  return file.type.startsWith('image/') || /\.(jpe?g|png|webp|gif|bmp|avif|svg|heic|heif|tiff?)$/i.test(file.name);
}

export interface OpenedImage {
  image: Pick<ImageSource, 'file' | 'format' | 'rotate'>;
  /** Size in points, as displayed, at the web's 96 pixels per inch. */
  width: number;
  height: number;
  thumb: string;
}

/** Reads an image and converts it, if needed, to something a PDF can hold. */
export async function openImage(file: File): Promise<OpenedImage> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const url = URL.createObjectURL(new Blob([bytes], { type: file.type }));
  try {
    const picture = new Image();
    picture.src = url;
    await picture.decode();
    // The browser has already applied any EXIF rotation to these.
    const { naturalWidth: w, naturalHeight: h } = picture;
    if (!w || !h) throw new Error('The image has no size.');

    const shrink = Math.min(1, THUMB_SIZE / Math.max(w, h));
    const thumb = canReadCanvas()
      ? await draw(picture, w * shrink, h * shrink, 'image/webp')
      : new Blob([bytes], { type: file.type });
    return {
      image: await convert(bytes, picture, w, h),
      width: w * 0.75,
      height: h * 0.75,
      thumb: URL.createObjectURL(thumb),
    };
  } finally {
    URL.revokeObjectURL(url);
  }
}

async function convert(bytes: Uint8Array<ArrayBuffer>, picture: HTMLImageElement, w: number, h: number) {
  const starts = (...magic: number[]) => magic.every((b, i) => bytes[i] === b);
  if (starts(0xff, 0xd8)) {
    const clean = cleanJpeg(bytes);
    const rotate = ROTATE[clean.orientation];
    // Mirrored photos fall through and are redrawn the right way round.
    if (rotate !== undefined) {
      return { file: new Blob([clean.bytes as Uint8Array<ArrayBuffer>]), format: 'jpeg', rotate } as const;
    }
  }
  if (starts(0x89, 0x50, 0x4e, 0x47)) return { file: new Blob([bytes]), format: 'png', rotate: 0 } as const;

  // Photo formats become high-quality JPEGs; as PNGs they would be enormous.
  // Drawings (GIF, BMP, SVG) become PNGs, which keep their edges sharp.
  const riffWebp = starts(0x52, 0x49, 0x46, 0x46);
  const isoMedia = bytes[4] === 0x66 && bytes[5] === 0x74 && bytes[6] === 0x79 && bytes[7] === 0x70;
  const photo = riffWebp || isoMedia || starts(0xff, 0xd8);
  const file = await draw(picture, w, h, photo ? 'image/jpeg' : 'image/png');
  return { file, format: photo ? 'jpeg' : 'png', rotate: 0 } as const;
}

async function draw(picture: HTMLImageElement, w: number, h: number, type: string): Promise<Blob> {
  if (!canReadCanvas()) throw new CanvasBlocked();
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(w));
  canvas.height = Math.max(1, Math.round(h));
  const context = canvas.getContext('2d');
  if (!context) throw new Error('The image is too large.');
  if (type === 'image/jpeg') {
    context.fillStyle = '#fff'; // JPEG has no transparency; the paper is white
    context.fillRect(0, 0, canvas.width, canvas.height);
  }
  context.imageSmoothingQuality = 'high';
  context.drawImage(picture, 0, 0, canvas.width, canvas.height);
  const blob = await new Promise<Blob | null>((done) => canvas.toBlob(done, type, 0.95));
  if (!blob) throw new Error('The image is too large.');
  return blob;
}
