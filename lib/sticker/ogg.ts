// Encodes mono 48 kHz samples to Opus with WebCodecs and writes an Ogg container.
export const RATE = 48000;
const PACKET = 960;
const text = new TextEncoder();

const crcTable = Uint32Array.from({length: 256}, (_, index) => {
  let value = index << 24;
  for (let bit = 0; bit < 8; bit++) value = (value << 1) ^ (value < 0 ? 0x04c11db7 : 0);
  return value >>> 0;
});

export function oggPage(packet: Uint8Array, serial: number, sequence: number, granule: number, flags: number) {
  const segments = Math.floor(packet.length / 255) + 1;
  if (segments > 255) throw new Error('An Opus packet is too large');
  const page = new Uint8Array(27 + segments + packet.length);
  const view = new DataView(page.buffer);
  page.set(text.encode('OggS'));
  page[5] = flags;
  view.setBigUint64(6, BigInt(granule), true);
  view.setUint32(14, serial, true);
  view.setUint32(18, sequence, true);
  page[26] = segments;
  page.fill(255, 27, 27 + segments - 1);
  page[27 + segments - 1] = packet.length % 255;
  page.set(packet, 27 + segments);
  let crc = 0;
  for (const byte of page) crc = (crc << 8) ^ crcTable[(crc >>> 24) ^ byte];
  view.setUint32(22, crc >>> 0, true);
  return page;
}

function headers(preSkip: number) {
  const head = new Uint8Array(19);
  head.set(text.encode('OpusHead'));
  head.set([1, 1], 8);
  const view = new DataView(head.buffer);
  view.setUint16(10, preSkip, true);
  view.setUint32(12, RATE, true);
  const vendor = text.encode('Audio Stickers');
  const tags = new Uint8Array(16 + vendor.length);
  tags.set(text.encode('OpusTags'));
  new DataView(tags.buffer).setUint32(8, vendor.length, true);
  tags.set(vendor, 12);
  return [head, tags];
}

// Short fades stop clicks at the cut points. Returns null for silence.
function fade(samples: Float32Array) {
  const fadeIn = 0.02 * RATE;
  const fadeOut = 0.12 * RATE;
  let peak = 0;
  const result = samples.map((value, frame) => {
    const gain = Math.min(1, frame / fadeIn, (samples.length - 1 - frame) / fadeOut);
    peak = Math.max(peak, Math.abs(value * gain));
    return value * gain;
  });
  return peak >= 0.0001 ? result : null;
}

function samplesIn(packet: Uint8Array) {
  const config = packet[0] >> 3;
  const lengths = config >= 16 ? [120, 240, 480, 960] : config >= 12 ? [480, 960] : [480, 960, 1920, 2880];
  const code = packet[0] & 3;
  const frames = code === 0 ? 1 : code === 3 ? packet[1] & 63 : 2;
  return lengths[config % lengths.length] * frames;
}

async function encode(samples: Float32Array) {
  const config = {codec: 'opus', sampleRate: RATE, numberOfChannels: 1, bitrate: 64000};
  if (!globalThis.AudioEncoder || !(await AudioEncoder.isConfigSupported(config)).supported) {
    throw new Error('This browser cannot encode Opus audio. Use Chrome, Edge or Brave');
  }
  let preSkip = 312;
  const packets: Uint8Array[] = [];
  let failure: unknown;
  const encoder = new AudioEncoder({
    output(chunk, metadata) {
      const packet = new Uint8Array(chunk.byteLength);
      chunk.copyTo(packet);
      packets.push(packet);
      const description = metadata?.decoderConfig?.description as ArrayBuffer | undefined;
      if (description && description.byteLength >= 19 &&
          new TextDecoder().decode(new Uint8Array(description).subarray(0, 8)) === 'OpusHead') {
        preSkip = new DataView(description).getUint16(10, true);
      }
    },
    error(error) { failure = error; }
  });
  try {
    encoder.configure(config);
    // One extra packet covers encoder delay; the final granule trims the padding.
    for (let offset = 0; offset < samples.length + PACKET; offset += PACKET) {
      const data = new Float32Array(PACKET);
      data.set(samples.subarray(offset, offset + PACKET));
      const frame = new AudioData({
        format: 'f32', sampleRate: RATE, numberOfFrames: PACKET, numberOfChannels: 1,
        timestamp: offset * 1_000_000 / RATE, data
      });
      try { encoder.encode(frame); } finally { frame.close(); }
    }
    await encoder.flush();
    if (failure) throw failure;
  } finally {
    if (encoder.state !== 'closed') encoder.close();
  }
  return {packets, preSkip};
}

export async function encodeOgg(input: Float32Array): Promise<ArrayBuffer | null> {
  const samples = fade(input);
  if (!samples) return null;
  const {packets, preSkip} = await encode(samples);
  const serial = crypto.getRandomValues(new Uint32Array(1))[0];
  const [head, tags] = headers(preSkip);
  const pages = [oggPage(head, serial, 0, 0, 2), oggPage(tags, serial, 1, 0, 0)];
  const finalGranule = preSkip + samples.length;
  let granule = 0;
  for (const packet of packets) {
    granule += samplesIn(packet);
    const last = granule >= finalGranule;
    pages.push(oggPage(packet, serial, pages.length, last ? finalGranule : granule, last ? 4 : 0));
    if (last) return new Blob(pages, {type: 'audio/ogg'}).arrayBuffer();
  }
  throw new Error('Could not encode the full audio clip');
}
