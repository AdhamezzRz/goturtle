import { deflateSync } from 'node:zlib';

/**
 * Tiny PNG encoder for demo KYC scans (no image dependencies): a card or a
 * sheet of paper with a header band, a photo box and lines of "text". The
 * tint depends on the document type so the reviewer screens look varied.
 */
const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}

type Rgb = [number, number, number];

const TINT: Record<string, Rgb> = {
  COMMERCIAL_REGISTER: [0, 128, 76],
  TAX_CARD: [37, 99, 235],
  NATIONAL_ID_FRONT: [180, 83, 9],
  NATIONAL_ID_BACK: [146, 64, 14],
  DRIVING_LICENSE: [190, 18, 60],
  VEHICLE_LICENSE: [109, 40, 217],
  CRIMINAL_RECORD: [71, 85, 105],
  PERSONAL_PHOTO: [14, 116, 144],
};

/** A 320×200 RGB PNG of a document; `seed` varies the text lines. */
export function documentScan(type: string, seed = 0): Buffer {
  const w = 320;
  const h = 200;
  const tint = TINT[type] ?? [0, 128, 76];
  const bg: Rgb = [226, 228, 224];
  const paper: Rgb = [250, 249, 244];
  const ink: Rgb = [60, 64, 72];
  const light: Rgb = [196, 200, 206];
  const isPhoto = type === 'PERSONAL_PHOTO';
  const stride = w * 3 + 1;
  const raw = Buffer.alloc(stride * h);
  for (let y = 0; y < h; y++) {
    raw[y * stride] = 0;
    for (let x = 0; x < w; x++) {
      let c: Rgb = bg;
      const inCard = x >= 16 && x < w - 16 && y >= 16 && y < h - 16;
      if (inCard) {
        c = paper;
        if (isPhoto) {
          // Head and shoulders on a plain background.
          const dx = x - w / 2;
          const head = (dx * dx) / 900 + ((y - 82) * (y - 82)) / 1300 < 1;
          const body = y > 120 && Math.abs(dx) < 70 - (h - 16 - y) * 0.4;
          c = head ? [214, 170, 140] : body ? tint : [236, 240, 236];
        } else {
          if (y < 48) c = tint; // header band
          if (y >= 18 && y < 30 && x > 30 && x < 150) c = [255, 255, 255]; // title in the band
          if (x >= 32 && x < 112 && y >= 62 && y < 160) c = light; // photo / stamp box
          if (x >= 48 && x < 96 && y >= 76 && y < 120 && ((x - 72) ** 2) / 400 + ((y - 96) ** 2) / 500 < 1) c = [170, 176, 184];
          for (let line = 0; line < 6; line++) {
            const ly = 66 + line * 15;
            const len = 70 + ((seed * 37 + line * 53) % 100);
            if (y >= ly && y < ly + 5 && x >= 128 && x < 128 + len) c = line === 0 ? ink : [120, 126, 134];
          }
          if (Math.abs(x - 260) ** 2 + Math.abs(y - 150) ** 2 < 18 * 18 && Math.abs(x - 260) ** 2 + Math.abs(y - 150) ** 2 > 14 * 14) c = tint; // seal
        }
      }
      const i = y * stride + 1 + x * 3;
      raw[i] = c[0];
      raw[i + 1] = c[1];
      raw[i + 2] = c[2];
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}
