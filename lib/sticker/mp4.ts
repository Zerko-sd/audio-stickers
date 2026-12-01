// Reads a progressive MP4's H.264 sample table so WebCodecs can decode frames quickly.
// Returns null for anything unusual (fragmented MP4, rotation, edit lists) and the
// converter falls back to seeking a <video> element.
export type AvcSample = {timestamp: number; duration: number; key: boolean; data: Uint8Array};
export type AvcTrack = {config: VideoDecoderConfig; samples: AvcSample[]};

const label = new TextDecoder();
const micros = (value: number, scale: number) => Math.round(value * 1_000_000 / scale);
const hex = (value: number) => value.toString(16).padStart(2, '0');
type Box = {type: string; start: number; end: number};

export function readAvcTrack(buffer: ArrayBuffer): AvcTrack | null {
  const view = new DataView(buffer);
  const bytes = new Uint8Array(buffer);
  const u32 = (offset: number) => view.getUint32(offset);
  const typeAt = (offset: number) => label.decode(bytes.subarray(offset, offset + 4));
  const wide = (offset: number) => Number(view.getBigUint64(offset));

  function* boxes(start: number, end: number): Generator<Box> {
    for (let offset = start; offset + 8 <= end;) {
      const size = u32(offset);
      const header = size === 1 ? 16 : 8;
      const next = size === 1 ? offset + wide(offset + 8) : size ? offset + size : end;
      if (next < offset + header || next > end) throw new Error('Invalid MP4 box');
      yield {type: typeAt(offset + 4), start: offset + header, end: next};
      offset = next;
    }
  }
  const child = (box: Box | undefined | null, type: string, skip = 0) =>
    box ? [...boxes(box.start + skip, box.end)].find(item => item.type === type) : undefined;

  const moov = child({type: '', start: 0, end: bytes.length}, 'moov');
  const mvhd = child(moov, 'mvhd');
  if (!moov || !mvhd) return null;
  const movieScale = u32(mvhd.start + (bytes[mvhd.start] === 1 ? 20 : 12));
  const track = [...boxes(moov.start, moov.end)].find(box => {
    const handler = child(child(box, 'mdia'), 'hdlr');
    return box.type === 'trak' && handler && typeAt(handler.start + 8) === 'vide';
  });
  if (!track) return null;
  const tkhd = child(track, 'tkhd');
  if (!tkhd) return null;
  const matrix = tkhd.start + (bytes[tkhd.start] === 1 ? 52 : 40);
  if (u32(matrix) !== 65536 || u32(matrix + 4) || u32(matrix + 12) || u32(matrix + 16) !== 65536) return null;
  const media = child(track, 'mdia');
  const mdhd = child(media, 'mdhd');
  if (!mdhd) return null;
  const timescale = u32(mdhd.start + (bytes[mdhd.start] === 1 ? 20 : 12));
  const table = child(child(media, 'minf'), 'stbl');
  const descriptions = child(table, 'stsd');
  if (!descriptions || u32(descriptions.start + 4) !== 1) return null;
  const entry = child(descriptions, 'avc1', 8);
  const avc = child(entry, 'avcC', 78);
  if (!entry || !avc || !timescale || !movieScale) return null;
  const description = bytes.slice(avc.start, avc.end);
  const config: VideoDecoderConfig = {
    codec: 'avc1.' + [...description.subarray(1, 4)].map(hex).join(''),
    codedWidth: view.getUint16(entry.start + 24),
    codedHeight: view.getUint16(entry.start + 26),
    description
  };

  let shift = 0;
  const edits = child(child(track, 'edts'), 'elst');
  if (edits) {
    const longForm = bytes[edits.start] === 1;
    const stride = longForm ? 20 : 12;
    let empty = 0;
    let editStart: number | undefined;
    for (let index = 0; index < u32(edits.start + 4); index++) {
      const offset = edits.start + 8 + index * stride;
      const length = longForm ? wide(offset) : u32(offset);
      const mediaTime = longForm ? Number(view.getBigInt64(offset + 8)) : view.getInt32(offset + 4);
      if (u32(offset + stride - 4) !== 65536) return null;
      if (mediaTime === -1 && editStart === undefined) empty += length;
      else if (mediaTime >= 0 && editStart === undefined) editStart = mediaTime;
      else return null;
    }
    shift = micros(empty, movieScale) - micros(editStart ?? 0, timescale);
  }

  const mvex = child(moov, 'mvex');
  if (mvex) {
    const samples = readFragments(bytes, view, boxes, child, track, mvex, timescale, shift);
    return samples?.length ? {config, samples} : null;
  }

  const sizes = child(table, 'stsz');
  const times = child(table, 'stts');
  const composition = child(table, 'ctts');
  const chunkMap = child(table, 'stsc');
  const offsets = child(table, 'stco') || child(table, 'co64');
  const sync = child(table, 'stss');
  if (!sizes || !times || !chunkMap || !offsets) return null;
  const count = u32(sizes.start + 8);
  if (!count || count > Math.floor(bytes.length / 4)) return null;
  const fixedSize = u32(sizes.start + 4);

  function rows(box: Box | undefined, columns: number, signed = false) {
    if (!box) return [];
    const total = u32(box.start + 4);
    if (box.start + 8 + total * columns * 4 > box.end) throw new Error('Invalid MP4 sample table');
    return Array.from({length: total}, (_, index) => Array.from({length: columns}, (_, column) => {
      const offset = box.start + 8 + (index * columns + column) * 4;
      return signed && column === 1 ? view.getInt32(offset) : u32(offset);
    }));
  }

  function* expand(runs: number[][]) {
    for (const [length, value] of runs) for (let i = 0; i < length; i++) yield value;
    while (true) yield 0;
  }
  const durations = expand(rows(times, 2));
  const compositionOffsets = expand(rows(composition, 2, composition ? bytes[composition.start] === 1 : false));
  const chunks = rows(chunkMap, 3);
  if (!chunks.length || chunks[0][0] !== 1) return null;
  const keys = new Set(rows(sync, 1).map(row => row[0]));
  const chunkCount = u32(offsets.start + 4);
  const stride = offsets.type === 'co64' ? 8 : 4;
  if (offsets.start + 8 + chunkCount * stride > offsets.end ||
      (!fixedSize && sizes.start + 12 + count * 4 > sizes.end)) return null;

  let decodeTime = 0;
  let mapping = 0;
  const samples: AvcSample[] = [];
  for (let index = 1; index <= chunkCount; index++) {
    if (chunks[mapping + 1]?.[0] === index) mapping++;
    const at = offsets.start + 8 + (index - 1) * stride;
    let offset = stride === 8 ? wide(at) : u32(at);
    for (let inChunk = 0; inChunk < chunks[mapping][1]; inChunk++) {
      if (samples.length >= count) return null;
      const duration = durations.next().value as number;
      const length = fixedSize || u32(sizes.start + 12 + samples.length * 4);
      if (!duration || !length || offset + length > bytes.length) return null;
      samples.push({
        timestamp: micros(decodeTime + (compositionOffsets.next().value as number), timescale) + shift,
        duration: micros(duration, timescale),
        key: !sync || keys.has(samples.length + 1),
        data: bytes.subarray(offset, offset + length)
      });
      offset += length;
      decodeTime += duration;
    }
  }
  return samples.length === count ? {config, samples} : null;
}

// Fragmented MP4 (YouTube DASH, some Instagram files): samples live in moof/traf/trun boxes.
function readFragments(
  bytes: Uint8Array, view: DataView,
  boxes: (start: number, end: number) => Generator<Box>,
  child: (box: Box | undefined | null, type: string, skip?: number) => Box | undefined,
  track: Box, mvex: Box, timescale: number, shift: number
): AvcSample[] | null {
  const u32 = (offset: number) => view.getUint32(offset);
  const tkhd = child(track, 'tkhd')!;
  const trackId = u32(tkhd.start + (bytes[tkhd.start] === 1 ? 20 : 12));
  const trex = [...boxes(mvex.start, mvex.end)].find(box => box.type === 'trex' && u32(box.start + 4) === trackId);
  const defaults = {
    duration: trex ? u32(trex.start + 12) : 0,
    size: trex ? u32(trex.start + 16) : 0,
    flags: trex ? u32(trex.start + 20) : 0
  };
  const isKey = (flags: number) => !(flags & 0x10000);
  const samples: AvcSample[] = [];

  for (const moof of boxes(0, bytes.length)) {
    if (moof.type !== 'moof') continue;
    const moofStart = moof.start - 8;
    for (const traf of boxes(moof.start, moof.end)) {
      if (traf.type !== 'traf') continue;
      const tfhd = child(traf, 'tfhd');
      if (!tfhd || u32(tfhd.start + 4) !== trackId) continue;
      const tfFlags = u32(tfhd.start) & 0xffffff;
      let at = tfhd.start + 8;
      let base = moofStart;
      if (tfFlags & 0x01) { base = Number(view.getBigUint64(at)); at += 8; }
      if (tfFlags & 0x02) at += 4;
      const trackDuration = tfFlags & 0x08 ? u32(at) : defaults.duration; if (tfFlags & 0x08) at += 4;
      const trackSize = tfFlags & 0x10 ? u32(at) : defaults.size; if (tfFlags & 0x10) at += 4;
      const trackFlags = tfFlags & 0x20 ? u32(at) : defaults.flags;
      const tfdt = child(traf, 'tfdt');
      let decodeTime = tfdt
        ? (bytes[tfdt.start] === 1 ? Number(view.getBigUint64(tfdt.start + 4)) : u32(tfdt.start + 4))
        : 0;
      for (const trun of boxes(traf.start, traf.end)) {
        if (trun.type !== 'trun') continue;
        const version = bytes[trun.start];
        const flags = u32(trun.start) & 0xffffff;
        const count = u32(trun.start + 4);
        let p = trun.start + 8;
        let offset = base;
        if (flags & 0x01) { offset = base + view.getInt32(p); p += 4; }
        let firstFlags: number | undefined;
        if (flags & 0x04) { firstFlags = u32(p); p += 4; }
        for (let i = 0; i < count; i++) {
          const duration = flags & 0x100 ? u32(p) : trackDuration; if (flags & 0x100) p += 4;
          const size = flags & 0x200 ? u32(p) : trackSize; if (flags & 0x200) p += 4;
          let sampleFlags = flags & 0x400 ? u32(p) : trackFlags; if (flags & 0x400) p += 4;
          if (i === 0 && firstFlags !== undefined) sampleFlags = firstFlags;
          const cto = flags & 0x800 ? (version ? view.getInt32(p) : u32(p)) : 0; if (flags & 0x800) p += 4;
          if (!size || offset + size > bytes.length || p > trun.end) return null;
          samples.push({
            timestamp: micros(decodeTime + cto, timescale) + shift,
            duration: micros(duration, timescale),
            key: isKey(sampleFlags),
            data: bytes.subarray(offset, offset + size)
          });
          offset += size;
          decodeTime += duration;
        }
      }
    }
  }
  return samples;
}
