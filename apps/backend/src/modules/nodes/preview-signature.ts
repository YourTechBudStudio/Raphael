/**
 * Magic-byte signature detection for the allowed photo preview formats.
 *
 * The server checks the file's actual leading bytes against this allowlist before handing anything
 * to ImageMagick, and passes the detected format explicitly so a file with a misleading declared
 * media type can never reach another ImageMagick coder (such as SVG, MVG, or PDF).
 */

export type PreviewImageFormat = 'jpeg' | 'png' | 'webp' | 'gif' | 'heic' | 'avif';

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] as const;

const AVIF_BRANDS = new Set(['avif', 'avis']);
const HEIC_BRANDS = new Set(['heic', 'heix', 'hevc', 'hevx', 'mif1', 'msf1']);

const ascii4 = (bytes: Uint8Array, offset: number): string =>
  String.fromCharCode(
    bytes[offset] ?? 0,
    bytes[offset + 1] ?? 0,
    bytes[offset + 2] ?? 0,
    bytes[offset + 3] ?? 0,
  );

/**
 * Inspects the leading bytes of a file and returns its allowed preview format, or `undefined` if
 * the bytes do not start with a supported raster photo signature.
 */
export const detectPreviewImageFormat = (bytes: Uint8Array): PreviewImageFormat | undefined => {
  if (bytes.length < 12) return undefined;

  // JPEG: FF D8 FF
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'jpeg';
  }

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (PNG_SIGNATURE.every((byte, index) => bytes[index] === byte)) {
    return 'png';
  }

  // GIF: GIF87a or GIF89a
  if (
    bytes[0] === 0x47 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x38 &&
    (bytes[4] === 0x37 || bytes[4] === 0x39) &&
    bytes[5] === 0x61
  ) {
    return 'gif';
  }

  // WebP: RIFF....WEBP
  if (ascii4(bytes, 0) === 'RIFF' && ascii4(bytes, 8) === 'WEBP') {
    return 'webp';
  }

  // ISO BMFF (HEIC / HEIF / AVIF): [4-byte big-endian size]['ftyp'][4-byte major][4-byte minor][compatible...]
  if (bytes.length >= 16 && ascii4(bytes, 4) === 'ftyp') {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const boxSize = view.getUint32(0, false);
    const boxEnd =
      boxSize === 0 ? bytes.length : Math.min(bytes.length, boxSize >= 16 ? boxSize : 0);
    if (boxEnd >= 16) {
      const brands: string[] = [ascii4(bytes, 8)];
      for (let offset = 16; offset + 4 <= boxEnd; offset += 4) {
        brands.push(ascii4(bytes, offset));
      }
      // Check AVIF before HEIC because AVIF files routinely list `mif1` as a compatible brand.
      if (brands.some((brand) => AVIF_BRANDS.has(brand))) return 'avif';
      if (brands.some((brand) => HEIC_BRANDS.has(brand))) return 'heic';
    }
  }

  return undefined;
};
