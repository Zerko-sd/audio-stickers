// Resolves a YouTube video to small H.264 + AAC streams and streams their bytes.
// Stream URLs are bound to the IP that requested them, so every media request
// resolves again inside the same function invocation that downloads it.
import vm from 'node:vm';
import {Agent, fetch as undiciFetch} from 'undici';
import {Innertube, Platform, UniversalCache} from 'youtubei.js';

// YouTube's player script deciphers stream URLs. Run it in an empty VM context.
Platform.shim.eval = (data: {output: string}, env: Record<string, unknown>) => vm.runInNewContext(
  `(function(){${data.output}\nreturn process(${JSON.stringify(env.n ?? '')}, ` +
  `${JSON.stringify(env.sp ?? '')}, ${JSON.stringify(env.sig ?? '')})})()`,
  {}, {timeout: 5000}) as never;

// youtube.com answers with headers larger than Node's 16 KB default.
const dispatcher = new Agent({maxHeaderSize: 256 * 1024});
const fetchWithLargeHeaders = (async (input: RequestInfo | URL, init?: RequestInit) => {
  // youtubei.js passes global Request objects; undici's fetch wants plain values.
  if (input instanceof Request) {
    const body = input.body ? await input.arrayBuffer() : undefined;
    init = {method: input.method, headers: input.headers, body, redirect: input.redirect, signal: input.signal, ...init};
    input = input.url;
  }
  return undiciFetch(input as string, {...init, dispatcher} as never) as unknown as Response;
}) as typeof fetch;

const CLIENTS = ['IOS', 'MWEB', 'TV_SIMPLY', 'WEB', 'ANDROID_VR'] as const;
export const MAX_SECONDS = 60 * 60;
const MAX_TRACK_BYTES = 90 * 1024 * 1024;
const CHUNK = 8 * 1024 * 1024;

export class YouTubeError extends Error {
  constructor(message: string, readonly status = 422) { super(message); }
}

export function youtubeId(value: string): string | null {
  let url: URL;
  try { url = new URL(value.trim()); } catch { return null; }
  const host = url.hostname.replace(/^(www|m|music)\./, '');
  const valid = (id?: string | null) => id && /^[\w-]{11}$/.test(id) ? id : null;
  if (host === 'youtu.be') return valid(url.pathname.split('/')[1]);
  if (host !== 'youtube.com' && host !== 'youtube-nocookie.com') return null;
  if (url.pathname === '/watch') return valid(url.searchParams.get('v'));
  const match = url.pathname.match(/^\/(?:shorts|embed|live|v)\/([\w-]{11})/);
  return valid(match?.[1]);
}

type Format = {
  itag: number; mime_type: string; has_audio: boolean; has_video: boolean;
  height?: number; content_length?: number; bitrate: number; url?: string;
  approx_duration_ms?: number;
  decipher(player: unknown): Promise<string> | string;
};

type Plan = {video: Format; audio: Format | null};

let client: Promise<Innertube> | null = null;
function innertube() {
  client ??= Innertube.create({
    cache: new UniversalCache(false), generate_session_locally: true, fetch: fetchWithLargeHeaders
  }).catch(error => { client = null; throw error; });
  return client;
}

const isAvc = (format: Format) => format.mime_type.startsWith('video/mp4') && format.mime_type.includes('avc1');
const size = (format: Format, seconds: number) =>
  format.content_length || Math.ceil(format.bitrate * seconds / 8);

function choose(formats: Format[], seconds: number): Plan | null {
  const audio = formats
    .filter(f => !f.has_video && f.has_audio && f.mime_type.startsWith('audio/mp4'))
    .sort((a, b) => a.bitrate - b.bitrate)
    .find(f => f.bitrate >= 90_000) ?? null;
  const video = formats
    .filter(f => f.has_video && !f.has_audio && isAvc(f) && (f.height ?? 0) <= 720 &&
      size(f, seconds) <= MAX_TRACK_BYTES)
    .sort((a, b) => (b.height ?? 0) - (a.height ?? 0))[0];
  if (audio && video) return {video, audio};
  const muxed = formats.find(f => f.has_video && f.has_audio && isAvc(f) && size(f, seconds) <= MAX_TRACK_BYTES);
  return muxed ? {video: muxed, audio: null} : null;
}

async function resolve(id: string) {
  const yt = await innertube();
  let blocked = false;
  for (const name of CLIENTS) {
    try {
      const info = await yt.getBasicInfo(id, {client: name});
      const status = info.playability_status?.status;
      if (status === 'LOGIN_REQUIRED') { blocked = true; continue; }
      if (status !== 'OK') continue;
      if (info.basic_info.is_live) throw new YouTubeError('Live streams are not supported');
      const seconds = info.basic_info.duration ?? 0;
      if (seconds > MAX_SECONDS) throw new YouTubeError('That video is over an hour long. Pick a shorter video');
      const data = info.streaming_data;
      const formats = [...(data?.formats ?? []), ...(data?.adaptive_formats ?? [])] as unknown as Format[];
      const plan = choose(formats, seconds);
      if (!plan) continue;
      return {yt, info, plan, seconds};
    } catch (error) {
      if (error instanceof YouTubeError) throw error;
    }
  }
  throw new YouTubeError(blocked
    ? 'YouTube blocks cloud servers, so this link cannot load here. Use the Grab YouTube button below instead (no sign-in needed)'
    : 'YouTube would not share this video. It may be private, age-restricted or region-locked', 502);
}

export async function youtubeInfo(id: string) {
  const {info, plan, seconds} = await resolve(id);
  return {
    id,
    title: info.basic_info.title ?? 'YouTube video',
    author: info.basic_info.author ?? '',
    duration: seconds,
    height: plan.video.height ?? 0,
    separateAudio: Boolean(plan.audio),
    bytes: size(plan.video, seconds) + (plan.audio ? size(plan.audio, seconds) : 0)
  };
}

// Streams one track. googlevideo throttles single large responses, so fetch in ranges.
export async function youtubeTrack(id: string, kind: 'video' | 'audio') {
  const {yt, plan} = await resolve(id);
  const format = kind === 'audio' ? plan.audio : plan.video;
  if (!format) throw new YouTubeError('This video has no separate audio track', 404);
  const url = format.url || await format.decipher(yt.session.player);
  const total = format.content_length;
  let offset = 0;

  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (total && offset >= total) return controller.close();
      const end = total ? Math.min(total, offset + CHUNK) - 1 : offset + CHUNK - 1;
      const response = await fetch(url, {headers: {range: `bytes=${offset}-${end}`}});
      if (response.status === 416) return controller.close();
      if (!response.ok || !response.body) {
        return controller.error(new Error(`YouTube returned ${response.status}`));
      }
      const reader = response.body.getReader();
      let received = 0;
      while (true) {
        const {value, done} = await reader.read();
        if (done) break;
        received += value.length;
        controller.enqueue(value);
      }
      offset += received;
      if (!received || offset > MAX_TRACK_BYTES || (!total && received < CHUNK)) controller.close();
    }
  });
  return {body, length: total, mime: format.mime_type.split(';')[0]};
}
