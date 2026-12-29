import decoderUrl from '@jsquash/jpeg/codec/dec/mozjpeg_dec.wasm?url';
import encoderUrl from '@jsquash/jpeg/codec/enc/mozjpeg_enc.wasm?url';
import { mozjpeg } from './mozjpeg';

/** Fetches the JPEG code from our own site. Only needed when compressing. */
export async function loadJpegCodec() {
  const load = async (url: string) => {
    const response = await fetch(new URL(url, import.meta.url)); // the worker itself has no address to be relative to
    if (!response.ok) throw new Error('The compression tool could not be loaded. Check your connection.');
    return WebAssembly.compile(await response.arrayBuffer());
  };
  const [decoder, encoder] = await Promise.all([load(decoderUrl), load(encoderUrl)]);
  return mozjpeg(decoder, encoder);
}
