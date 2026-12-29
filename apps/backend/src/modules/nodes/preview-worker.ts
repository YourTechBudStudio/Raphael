import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { parentPort } from 'node:worker_threads';

import {
  AlphaAction,
  ColorProfile,
  ColorSpace,
  ImageMagick,
  MagickColors,
  MagickError,
  MagickFormat,
  MagickGeometry,
  MagickImage,
  MagickReadSettings,
  initializeImageMagick,
} from '@imagemagick/magick-wasm';

import type { PreviewImageFormat } from './preview-signature.ts';
import { buildSrgbIcc } from './preview-srgb-profile.ts';

/**
 * Worker thread that decodes one photo at a time into a small sRGB JPEG preview using
 * `@imagemagick/magick-wasm`. Terminating this worker immediately frees its WebAssembly heap.
 *
 * Initialization failures, WebAssembly traps, and memory/resource exhaustion are intentionally
 * uncaught so the worker crashes and the parent service classifies them as transient `crashed`
 * faults without recording the photo as `unavailable`.
 */

export interface PreviewWorkerRequest {
  readonly id: number;
  readonly bytes: Uint8Array<ArrayBuffer>;
  readonly format: PreviewImageFormat;
  readonly maxPixels: number;
  readonly maxDimension: number;
  readonly quality: number;
}

export type PreviewWorkerResponse =
  | { readonly id: number; readonly ok: true; readonly bytes: Uint8Array<ArrayBuffer> }
  | { readonly id: number; readonly ok: false; readonly reason: 'too_large' | 'undecodable' };

const FORMAT_MAP: Readonly<Record<PreviewImageFormat, MagickFormat>> = {
  jpeg: MagickFormat.Jpeg,
  png: MagickFormat.Png,
  webp: MagickFormat.WebP,
  gif: MagickFormat.Gif,
  heic: MagickFormat.Heic,
  avif: MagickFormat.Avif,
};

const FATAL_MAGICK_MESSAGE =
  /memory allocation failed|unable to acquire|cache resources exhausted|out of memory|resource limit/iu;

/**
 * Only image-intrinsic ImageMagick errors count as `undecodable`. WebAssembly traps, `RangeError`,
 * and memory/resource exhaustion are rethrown so the worker crashes and is not reused.
 */
const isImageDecodeError = (error: unknown): boolean => {
  if (!(error instanceof MagickError)) return false;
  return !FATAL_MAGICK_MESSAGE.test(error.message);
};

const require = createRequire(import.meta.url);
let initialized: Promise<void> | undefined;
let srgbProfile: ColorProfile | undefined;

const ensureInitialized = (): Promise<void> => {
  if (initialized === undefined) {
    const wasmPath = require.resolve('@imagemagick/magick-wasm/magick.wasm');
    const wasmBytes = readFileSync(wasmPath);
    initialized = initializeImageMagick(wasmBytes)
      .then(() => {
        srgbProfile = new ColorProfile(buildSrgbIcc());
      })
      .catch((error: unknown) => {
        initialized = undefined;
        throw error;
      });
  }
  return initialized;
};

const renderPreview = (request: PreviewWorkerRequest): PreviewWorkerResponse => {
  const settings = new MagickReadSettings();
  settings.format = FORMAT_MAP[request.format];
  settings.frameIndex = 0;
  settings.frameCount = 1;

  // Inspect header dimensions before decoding pixels so decompression bombs are rejected cheaply.
  const ping = MagickImage.create();
  try {
    ping.ping(request.bytes, settings);
    const width = ping.width;
    const height = ping.height;
    if (width <= 0 || height <= 0 || width * height > request.maxPixels) {
      return { id: request.id, ok: false, reason: 'too_large' };
    }
  } catch (error) {
    if (isImageDecodeError(error)) {
      return { id: request.id, ok: false, reason: 'undecodable' };
    }
    throw error;
  } finally {
    ping.dispose();
  }

  let output: Uint8Array<ArrayBuffer> | undefined;
  try {
    let tooLarge = false;
    ImageMagick.read(request.bytes, settings, (image) => {
      if (image.width <= 0 || image.height <= 0 || image.width * image.height > request.maxPixels) {
        tooLarge = true;
        return;
      }
      image.autoOrient();
      // Convert Display P3, CMYK, and other profiled images to sRGB before stripping profiles.
      // A damaged or mismatched optional ICC profile must not fail a good photo: fall back to the
      // decoded pixels on image-level profile errors, while rethrowing fatal WASM/memory faults.
      if (srgbProfile !== undefined) {
        try {
          const embedded = image.getColorProfile();
          if (
            embedded !== null &&
            (embedded.colorSpace === ColorSpace.CMYK) === (image.colorSpace === ColorSpace.CMYK)
          ) {
            image.transformColorSpace(srgbProfile);
          }
        } catch (error) {
          if (!isImageDecodeError(error)) throw error;
        }
      }
      if (image.colorSpace !== ColorSpace.sRGB && image.colorSpace !== ColorSpace.Gray) {
        image.colorSpace = ColorSpace.sRGB;
      }
      image.backgroundColor = MagickColors.White;
      image.alpha(AlphaAction.Remove);
      if (image.width > request.maxDimension || image.height > request.maxDimension) {
        const geometry = new MagickGeometry(request.maxDimension, request.maxDimension);
        geometry.greater = true;
        image.resize(geometry);
      }
      image.strip();
      image.quality = request.quality;
      image.write(MagickFormat.Jpeg, (data) => {
        // Copy out of WASM linear memory before `image` is disposed.
        output = new Uint8Array(data);
      });
    });
    if (tooLarge) {
      return { id: request.id, ok: false, reason: 'too_large' };
    }
  } catch (error) {
    if (isImageDecodeError(error)) {
      return { id: request.id, ok: false, reason: 'undecodable' };
    }
    throw error;
  }

  if (output === undefined || output.byteLength === 0) {
    return { id: request.id, ok: false, reason: 'undecodable' };
  }
  return { id: request.id, ok: true, bytes: output };
};

if (parentPort !== null) {
  const port = parentPort;
  port.on('message', (request: PreviewWorkerRequest) => {
    void ensureInitialized()
      .then(() => {
        const response = renderPreview(request);
        if (response.ok) {
          port.postMessage(response, [response.bytes.buffer]);
        } else {
          port.postMessage(response);
        }
      })
      .catch((error: unknown) => {
        // Re-throw on next tick so the worker exits with an error and the main thread classifies
        // it as a transient worker crash rather than an unpreviewable image.
        process.nextTick(() => {
          throw error;
        });
      });
  });
}
