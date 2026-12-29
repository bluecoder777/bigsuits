import decode, { init as initDecoder } from '@jsquash/jpeg/decode.js';
import encode, { init as initEncoder } from '@jsquash/jpeg/encode.js';
import type { JpegCodec, Pixels } from './compress';

// The library's types leave out that it accepts a compiled module.
type Init = (module: WebAssembly.Module) => Promise<void>;

const GRAYSCALE = 1;
const YCBCR = 3;

/**
 * JPEG in WebAssembly rather than through a canvas, which some privacy browsers
 * fill with noise when it is read back.
 */
export async function mozjpeg(decoder: WebAssembly.Module, encoder: WebAssembly.Module): Promise<JpegCodec> {
  const startDecoder = () => (initDecoder as unknown as Init)(decoder);
  const startEncoder = () => (initEncoder as unknown as Init)(encoder);
  await Promise.all([startDecoder(), startEncoder()]);

  /** A crash, such as running out of memory, leaves the module unusable, so start a new one. */
  const guard = async <T>(work: Promise<T>, restart: () => Promise<void>) => {
    try {
      return await work;
    } catch (e) {
      await restart();
      throw e;
    }
  };

  return {
    decode: (jpeg) => guard(decode(jpeg as unknown as ArrayBuffer), startDecoder) as Promise<Pixels>,
    encode: async (pixels, quality, gray) =>
      new Uint8Array(
        await guard(
          encode(pixels as ImageData, { quality, color_space: gray ? GRAYSCALE : YCBCR }),
          startEncoder,
        ),
      ),
  };
}
