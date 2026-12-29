/**
 * Builds a minimal valid ICC v2.1 sRGB profile (IEC 61966-2.1, D50 Bradford-adapted XYZ primaries
 * and exact 256-entry sRGB transfer curve) so Display P3 and CMYK images convert accurately to
 * sRGB before profiles are stripped.
 */
export const buildSrgbIcc = (): Uint8Array => {
  const s15Fixed16 = (value: number): number => Math.round(value * 65536);
  const xyzTag = (x: number, y: number, z: number): Buffer => {
    const buf = Buffer.alloc(20);
    buf.write('XYZ ', 0, 'ascii');
    buf.writeInt32BE(s15Fixed16(x), 8);
    buf.writeInt32BE(s15Fixed16(y), 12);
    buf.writeInt32BE(s15Fixed16(z), 16);
    return buf;
  };
  const curvTag = (): Buffer => {
    const count = 256;
    const buf = Buffer.alloc(12 + count * 2);
    buf.write('curv', 0, 'ascii');
    buf.writeUInt32BE(count, 8);
    for (let i = 0; i < count; i += 1) {
      const s = i / (count - 1);
      const linear = s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
      buf.writeUInt16BE(Math.round(linear * 65535), 12 + i * 2);
    }
    return buf;
  };
  const textTag = (signature: string, value: string): Buffer => {
    const buf = Buffer.alloc(8 + value.length + 1);
    buf.write(signature, 0, 'ascii');
    buf.write(value, 8, 'ascii');
    return buf;
  };
  const descTag = (value: string): Buffer => {
    const len = value.length + 1;
    const buf = Buffer.alloc(12 + len + 4 + 4 + 2 + 1 + 67);
    buf.write('desc', 0, 'ascii');
    buf.writeUInt32BE(len, 8);
    buf.write(value, 12, 'ascii');
    return buf;
  };

  const trc = curvTag();
  const uniqueTags: readonly (readonly [string, Buffer])[] = [
    ['desc', descTag('sRGB')],
    ['cprt', textTag('text', 'Public Domain')],
    ['wtpt', xyzTag(0.95045, 1.0, 1.08905)],
    ['rXYZ', xyzTag(0.4360747, 0.2225045, 0.0139322)],
    ['gXYZ', xyzTag(0.3850649, 0.7168786, 0.0971045)],
    ['bXYZ', xyzTag(0.1430804, 0.0606169, 0.7141733)],
  ];

  const headerSize = 128;
  const tagCount = uniqueTags.length + 3;
  const tableSize = 4 + tagCount * 12;
  const align4 = (n: number): number => (n + 3) & ~3;

  let offset = headerSize + tableSize;
  const entries: { readonly sig: string; readonly offset: number; readonly size: number }[] = [];
  const blobs: Buffer[] = [];
  for (const [sig, data] of uniqueTags) {
    entries.push({ sig, offset, size: data.length });
    const padded = Buffer.alloc(align4(data.length));
    data.copy(padded);
    blobs.push(padded);
    offset += padded.length;
  }
  const trcOffset = offset;
  const paddedTrc = Buffer.alloc(align4(trc.length));
  trc.copy(paddedTrc);
  blobs.push(paddedTrc);
  offset += paddedTrc.length;
  for (const sig of ['rTRC', 'gTRC', 'bTRC']) {
    entries.push({ sig, offset: trcOffset, size: trc.length });
  }

  const icc = Buffer.alloc(offset);
  icc.writeUInt32BE(offset, 0);
  icc.writeUInt32BE(0x02100000, 8);
  icc.write('mntr', 12, 'ascii');
  icc.write('RGB ', 16, 'ascii');
  icc.write('XYZ ', 20, 'ascii');
  icc.write('acsp', 36, 'ascii');
  icc.writeInt32BE(s15Fixed16(0.9642), 68);
  icc.writeInt32BE(s15Fixed16(1.0), 72);
  icc.writeInt32BE(s15Fixed16(0.8249), 76);

  icc.writeUInt32BE(entries.length, headerSize);
  let pos = headerSize + 4;
  for (const entry of entries) {
    icc.write(entry.sig, pos, 'ascii');
    icc.writeUInt32BE(entry.offset, pos + 4);
    icc.writeUInt32BE(entry.size, pos + 8);
    pos += 12;
  }
  let dataPos = headerSize + tableSize;
  for (const blob of blobs) {
    blob.copy(icc, dataPos);
    dataPos += blob.length;
  }
  return new Uint8Array(icc);
};
