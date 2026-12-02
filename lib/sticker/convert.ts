// Turns a trimmed, cropped part of a video into a WhatsApp sound sticker:
// a ≤500 KB animated 512×512 WebP and a ≤1 MB mono Ogg Opus clip.
import {encodeOgg, RATE} from './ogg';
import {animatedWebP, stickerExif, STICKER_SIDE, type Frame} from './webp';
import {readAvcTrack, type AvcTrack} from './mp4';

export const WEBP_LIMIT = 500_000;
export const OGG_LIMIT = 1_000_000;
export const MIN_CLIP = 1;
export const MAX_CLIP = 10;
const badVideo = 'Could not read the video. Try another source';
const tooBusy = 'This part is too busy to fit 500 KB. Pick a shorter or calmer part, or crop tighter';

/** Crop rectangle as fractions of the video frame (0–1). */
export type Crop = {x: number; y: number; w: number; h: number};

function mediaEvent(video: HTMLVideoElement, event: string, action: () => void) {
  return new Promise<void>((resolve, reject) => {
    const controller = new AbortController();
    const options = {once: true, signal: controller.signal};
    const finish = (failed: boolean) => {
      clearTimeout(timer);
      controller.abort();
      if (failed) reject(new Error(badVideo));
      else resolve();
    };
    video.addEventListener(event, () => finish(false), options);
    video.addEventListener('error', () => finish(true), options);
    const timer = setTimeout(() => finish(true), 10000);
    try { action(); } catch { finish(true); }
  });
}

export async function loadVideoElement(url: string, video: HTMLVideoElement) {
  await mediaEvent(video, 'loadeddata', () => { video.src = url; });
  if (!Number.isFinite(video.duration) || !video.videoWidth || !video.videoHeight) throw new Error(badVideo);
}

export async function decodeAudio(buffer: ArrayBuffer): Promise<AudioBuffer> {
  const context = new AudioContext({sampleRate: RATE});
  try {
    return await context.decodeAudioData(buffer.slice(0));
  } catch {
    throw new Error('This video has no sound we can read');
  } finally {
    await context.close();
  }
}

function mono(audio: AudioBuffer, start: number, duration: number) {
  const channels = Array.from({length: audio.numberOfChannels}, (_, i) => audio.getChannelData(i));
  const length = Math.round(duration * RATE);
  const samples = new Float32Array(length);
  const first = start * audio.sampleRate;
  const ratio = audio.sampleRate / RATE;
  for (const channel of channels) {
    for (let index = 0; index < length; index++) {
      const position = first + index * ratio;
      const sample = Math.floor(position);
      const value = channel[sample] ?? 0;
      const next = channel[sample + 1] ?? 0;
      samples[index] += (value + (next - value) * (position - sample)) / channels.length;
    }
  }
  return samples;
}

function timeline(duration: number, fps: number) {
  const total = Math.round(duration * 1000);
  const step = 1000 / fps;
  return Array.from({length: Math.ceil(total / step)}, (_, index) => ({
    offset: Math.round(index * step),
    duration: Math.min(total, Math.round((index + 1) * step)) - Math.round(index * step)
  })).filter(frame => frame.duration > 0);
}

type Plan = ReturnType<typeof timeline>;

/** Draws the crop into the 512 canvas, centred, with transparent bars if it is not square. */
function draw(canvas: HTMLCanvasElement, source: CanvasImageSource, width: number, height: number, crop: Crop) {
  const context = canvas.getContext('2d')!;
  const sx = crop.x * width;
  const sy = crop.y * height;
  const sw = Math.max(1, crop.w * width);
  const sh = Math.max(1, crop.h * height);
  const scale = STICKER_SIDE / Math.max(sw, sh);
  const dw = Math.round(sw * scale);
  const dh = Math.round(sh * scale);
  context.clearRect(0, 0, STICKER_SIDE, STICKER_SIDE);
  context.imageSmoothingQuality = 'high';
  const top = (STICKER_SIDE - dh) / 2;
  context.drawImage(source, sx, sy, sw, sh, (STICKER_SIDE - dw) / 2, top, dw, dh);
  stamp(context, top + dh);
}

export const CLUB_NAME = 'The DAO Community';

/** Club name on every frame: a dark label centred on the bottom edge of the picture. */
function stamp(context: CanvasRenderingContext2D, bottom: number) {
  const family = getComputedStyle(document.body).fontFamily || 'system-ui, sans-serif';
  const label = CLUB_NAME.toUpperCase();
  context.font = `700 22px ${family}`;
  context.letterSpacing = '1px';
  const width = Math.ceil(context.measureText(label).width) + 24;
  const height = 34;
  const x = Math.round((STICKER_SIDE - width) / 2);
  const y = Math.round(bottom - height - 10);
  context.fillStyle = 'rgba(5, 23, 31, 0.88)';
  context.fillRect(x, y, width, height);
  context.fillStyle = '#ffffff';
  context.textAlign = 'center';
  context.textBaseline = 'middle';
  context.fillText(label, STICKER_SIDE / 2, y + height / 2 + 1);
}

async function encodeFrame(bitmap: ImageBitmap, duration: number, quality: number): Promise<Frame> {
  const canvas = new OffscreenCanvas(STICKER_SIDE, STICKER_SIDE);
  canvas.getContext('2d')!.drawImage(bitmap, 0, 0);
  const blob = await canvas.convertToBlob({type: 'image/webp', quality});
  if (blob.type !== 'image/webp') throw new Error('This browser cannot encode WebP. Use Chrome, Edge or Brave');
  return {blob, duration};
}

// Runs `task` over `items` with at most `limit` in flight, keeping the order of results.
async function pool<T, R>(items: T[], limit: number, task: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await task(items[index]);
    }
  };
  await Promise.all(Array.from({length: Math.min(limit, items.length)}, worker));
  return results;
}

// Frames are decoded and cropped once into 512×512 bitmaps, then re-encoded per quality step.
const snapshot = (canvas: HTMLCanvasElement) => createImageBitmap(canvas);

async function framesFromElement(video: HTMLVideoElement, plan: Plan, start: number,
  canvas: HTMLCanvasElement, crop: Crop, report: (f: number) => void) {
  const frames: ImageBitmap[] = [];
  for (const step of plan) {
    const time = start + step.offset / 1000;
    if (Math.abs(video.currentTime - time) > 0.001 || video.seeking) {
      await mediaEvent(video, 'seeked', () => { video.currentTime = time; });
    }
    draw(canvas, video, video.videoWidth, video.videoHeight, crop);
    frames.push(await snapshot(canvas));
    report(frames.length / plan.length);
  }
  return frames;
}

async function framesFromDecoder(track: AvcTrack, plan: Plan, start: number,
  canvas: HTMLCanvasElement, crop: Crop, report: (f: number) => void) {
  const {config, samples} = track;
  const startUs = Math.round(start * 1_000_000);
  const endUs = startUs + 1000 * plan[plan.length - 1].offset;
  let first = 0;
  let last = -1;
  samples.forEach(({timestamp, key}, index) => {
    if (key && timestamp <= startUs) first = index;
    if (timestamp <= endUs) last = index;
  });
  // Feed a few samples past the end so B-frame reordering can output the last frames.
  for (let extra = 0; extra < 16 && last + 1 < samples.length && !samples[last + 1].key; extra++) last++;

  const frames: ImageBitmap[] = [];
  const queue: VideoFrame[] = [];
  let previous: VideoFrame | undefined;
  let failure: unknown;
  let lastOutput = performance.now();
  // Frames are handled as soon as they are output, also while flush() is pending.
  // Holding them until flush resolves exhausts the hardware decoder's buffers and deadlocks.
  let pump: Promise<void> = Promise.resolve();
  const decoder = new VideoDecoder({
    output: frame => {
      lastOutput = performance.now();
      queue.push(frame);
      pump = pump.then(consume).catch(error => { failure ??= error; });
    },
    error: error => { failure = error; }
  });
  // Watchdog: if the decoder stops producing frames, close it so the caller falls back.
  const watchdog = setInterval(() => {
    if (performance.now() - lastOutput > 8000 && decoder.state !== 'closed') {
      failure = new Error('Video decoder stalled');
      decoder.close();
    }
  }, 1000);

  const write = async (frame: VideoFrame) => {
    draw(canvas, frame, frame.displayWidth, frame.displayHeight, crop);
    frames.push(await snapshot(canvas));
    report(frames.length / plan.length);
  };
  async function consume() {
    while (queue.length) {
      const frame = queue.shift()!;
      if (failure || frames.length >= plan.length) { frame.close(); continue; }
      try {
        while (frames.length < plan.length && startUs + plan[frames.length].offset * 1000 < frame.timestamp) {
          await write(previous ?? frame);
        }
        previous?.close();
        previous = frame;
      } catch (error) {
        frame.close();
        throw error;
      }
    }
  }

  try {
    decoder.configure(config);
    for (let index = first; index <= last && frames.length < plan.length; index++) {
      if (failure) throw failure;
      const {key, ...sample} = samples[index];
      decoder.decode(new EncodedVideoChunk({...sample, type: key ? 'key' : 'delta'}));
      if (decoder.decodeQueueSize >= 8) {
        await new Promise(resolve => {
          decoder.addEventListener('dequeue', resolve, {once: true});
          setTimeout(resolve, 1000);
        });
      }
      await pump;
    }
    if (frames.length < plan.length && !failure) await decoder.flush();
    await pump;
    if (failure) throw failure;
    if (!previous) throw new Error(badVideo);
    while (frames.length < plan.length) await write(previous);
    return frames;
  } catch (error) {
    for (const bitmap of frames) bitmap.close();
    throw error;
  } finally {
    clearInterval(watchdog);
    if (decoder.state !== 'closed') decoder.close();
    previous?.close();
    for (const frame of queue) frame.close();
  }
}

const SOURCE_FPS = 15;

export type StickerResult = {webp: ArrayBuffer; ogg: ArrayBuffer; duration: number};

export async function makeSticker(options: {
  video: ArrayBuffer; audio: AudioBuffer; start: number; end: number; crop: Crop;
  onProgress?: (fraction: number) => void;
}): Promise<StickerResult> {
  const {video: buffer, audio, start, end, crop, onProgress = () => {}} = options;
  const duration = end - start;
  const began = performance.now();
  if (!(start >= 0) || duration < MIN_CLIP - 1e-6 || duration > MAX_CLIP + 1e-6) {
    throw new Error(`Choose ${MIN_CLIP}–${MAX_CLIP} seconds`);
  }
  const ogg = await encodeOgg(mono(audio, start, duration));
  if (!ogg) throw new Error('That part is silent. Pick a part with sound');
  if (ogg.byteLength > OGG_LIMIT) throw new Error(tooBusy);
  const exif = await stickerExif(ogg);
  console.debug('[audio-stickers] ' + JSON.stringify({ogg: ogg.byteLength, ms: Math.round(performance.now() - began)}));
  onProgress(0.08);

  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = STICKER_SIDE;
  let track: AvcTrack | null = null;
  let why = '';
  try {
    track = 'VideoDecoder' in globalThis ? readAvcTrack(buffer) : null;
    if (!track) why = 'no readable H.264 sample table';
    if (track && !(await VideoDecoder.isConfigSupported(track.config)).supported) {
      why = `decoder does not support ${track.config.codec}`;
      track = null;
    }
  } catch (error) {
    why = String(error);
    track = null;
  }

  // 1. Decode and crop every frame once.
  const plan = timeline(duration, SOURCE_FPS);
  const decodeReport = (f: number) => onProgress(0.08 + 0.42 * f);
  let bitmaps: ImageBitmap[] | undefined;
  if (track) {
    try { bitmaps = await framesFromDecoder(track, plan, start, canvas, crop, decodeReport); }
    catch (error) { why = `decoder failed: ${error}`; bitmaps = undefined; track = null; }
  }
  if (why) console.debug('[audio-stickers] ' + JSON.stringify({fallback: why}));
  if (!bitmaps) {
    const video = document.createElement('video');
    video.muted = true;
    video.preload = 'auto';
    const url = URL.createObjectURL(new Blob([buffer]));
    try {
      await loadVideoElement(url, video);
      bitmaps = await framesFromElement(video, plan, start, canvas, crop, decodeReport);
    } finally {
      video.removeAttribute('src');
      video.load();
      URL.revokeObjectURL(url);
    }
  }

  console.debug('[audio-stickers] ' + JSON.stringify({decoded: bitmaps.length, decoder: Boolean(track), ms: Math.round(performance.now() - began)}));

  // 2. Step quality and frame rate down until the file fits WhatsApp's 500 KB limit.
  const attempts: [number, number][] = [[15, 0.85], [15, 0.6], [12, 0.45], [10, 0.34], [8, 0.24], [6, 0.15]];
  try {
    for (const [index, [fps, quality]] of attempts.entries()) {
      const steps = timeline(duration, fps);
      const bitmapAt = (offset: number) =>
        bitmaps![Math.min(bitmaps!.length - 1, Math.floor(offset * SOURCE_FPS / 1000 + 1e-6))];
      // Estimate this setting from every fifth frame and skip it if it clearly will not fit.
      if (index < attempts.length - 1) {
        const sample = steps.filter((_, i) => i % 5 === 0);
        const sizes = await pool(sample, 12, async step => (await encodeFrame(bitmapAt(step.offset), 0, quality)).blob.size);
        const estimate = sizes.reduce((a, b) => a + b, 0) / sample.length * steps.length;
        if (estimate > WEBP_LIMIT * 1.08) continue;
      }
      let done = 0;
      // convertToBlob encodes off the main thread, so many frames encode in parallel.
      const frames = await pool(steps, 12, async step => {
        const frame = await encodeFrame(bitmapAt(step.offset), step.duration, quality);
        onProgress(0.5 + 0.49 * (index + ++done / steps.length) / attempts.length);
        return frame;
      });
      const webp = await animatedWebP(frames, exif);
      console.debug('[audio-stickers] ' + JSON.stringify({fps, quality, kb: Math.round(webp.byteLength / 1000),
        decoder: Boolean(track), ms: Math.round(performance.now() - began)}));
      if (webp.byteLength <= WEBP_LIMIT) {
        onProgress(1);
        return {webp, ogg, duration};
      }
    }
    throw new Error(tooBusy);
  } finally {
    for (const bitmap of bitmaps) bitmap.close();
  }
}
