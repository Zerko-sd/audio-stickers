// Muxes 512×512 Canvas WebP frames into an animated WebP and embeds WhatsApp sticker metadata.
import {joinBytes, toBase64} from './bytes';

const text = new TextEncoder();
const label = new TextDecoder();
export const STICKER_SIDE = 512;

function chunk(kind: string, payload: Uint8Array) {
  const result = new Uint8Array(8 + payload.length + (payload.length % 2));
  result.set(text.encode(kind));
  new DataView(result.buffer).setUint32(4, payload.length, true);
  result.set(payload, 8);
  return result;
}

function setUint24(bytes: Uint8Array, offset: number, value: number) {
  bytes[offset] = value & 255;
  bytes[offset + 1] = (value >> 8) & 255;
  bytes[offset + 2] = (value >> 16) & 255;
}

function canvasSize(bytes: Uint8Array, offset: number) {
  setUint24(bytes, offset, STICKER_SIDE - 1);
  setUint24(bytes, offset + 3, STICKER_SIDE - 1);
}

// Keeps only the image chunks (ALPH/VP8/VP8L) of a single-frame WebP.
function imageChunks(frame: ArrayBuffer) {
  const bytes = new Uint8Array(frame);
  const view = new DataView(frame);
  if (bytes.length < 12 || label.decode(bytes.subarray(0, 4)) !== 'RIFF' ||
      label.decode(bytes.subarray(8, 12)) !== 'WEBP') throw new Error('The browser did not create a WebP frame');
  const chunks: Uint8Array[] = [];
  let image = false;
  let alpha = false;
  for (let offset = 12; offset + 8 <= bytes.length;) {
    const type = label.decode(bytes.subarray(offset, offset + 4));
    const length = view.getUint32(offset + 4, true);
    const next = offset + 8 + length + (length % 2);
    if (next > bytes.length) throw new Error('The browser returned an incomplete WebP frame');
    if (type === 'ALPH' || type === 'VP8 ' || type === 'VP8L') {
      chunks.push(bytes.subarray(offset, next));
      image ||= type !== 'ALPH';
      alpha ||= type === 'ALPH' || (type === 'VP8L' && Boolean(bytes[offset + 12] & 0x10));
    }
    offset = next;
  }
  if (!image) throw new Error('The browser returned a WebP frame with no image');
  return {chunks, alpha};
}

// WhatsApp reads sticker JSON from an EXIF IFD tag 0x5741. `sound-sha256` links the Ogg sound.
export async function stickerExif(ogg: ArrayBuffer) {
  const metadata = text.encode(JSON.stringify({
    'sticker-pack-id': 'the-dao-community',
    'sticker-pack-name': 'The DAO Community',
    'sticker-pack-publisher': 'The DAO Community',
    'emojis': ['🔊'],
    'sound-sha256': toBase64(await crypto.subtle.digest('SHA-256', ogg))
  }));
  const exif = new Uint8Array(22 + metadata.length);
  exif.set([0x49, 0x49, 0x2a, 0, 8, 0, 0, 0, 1, 0, 0x41, 0x57, 7, 0]);
  const view = new DataView(exif.buffer);
  view.setUint32(14, metadata.length, true);
  view.setUint32(18, 22, true);
  exif.set(metadata, 22);
  return exif;
}

export type Frame = {blob: Blob; duration: number};

export async function animatedWebP(frames: Frame[], exif: Uint8Array): Promise<ArrayBuffer> {
  if (!frames.length) throw new Error('No video frames were decoded');
  const header = new Uint8Array(10);
  header[0] = 0x02 | 0x08; // animation + EXIF
  canvasSize(header, 4);
  const animation = new Uint8Array(6);
  animation[3] = 255; // opaque white background hint, loop forever
  const parts: Uint8Array[] = [];
  for (const {blob, duration} of frames) {
    const {chunks, alpha} = imageChunks(await blob.arrayBuffer());
    if (alpha) header[0] |= 0x10;
    const frameHeader = new Uint8Array(16);
    canvasSize(frameHeader, 6);
    setUint24(frameHeader, 12, duration);
    frameHeader[15] = 0x02; // do not blend
    parts.push(chunk('ANMF', joinBytes([frameHeader, ...chunks])));
  }
  return chunk('RIFF', joinBytes([
    text.encode('WEBP'), chunk('VP8X', header), chunk('ANIM', animation), ...parts, chunk('EXIF', exif)
  ])).buffer as ArrayBuffer;
}
