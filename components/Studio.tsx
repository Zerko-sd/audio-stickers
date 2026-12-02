'use client';
import {useCallback, useEffect, useRef, useState} from 'react';
import {CropStage, squareCrop} from './CropStage';
import {Timeline, computePeaks, formatTime} from './Timeline';
import {Bookmarklet} from './Bookmarklet';
import {
  decodeAudio, loadVideoElement, makeSticker, MAX_CLIP, OGG_LIMIT, WEBP_LIMIT, type Crop, type StickerResult
} from '@/lib/sticker/convert';
import {saveLatest} from '@/lib/store';

type Tab = 'youtube' | 'instagram' | 'file';
type Media = {
  name: string; url: string; video: ArrayBuffer; audio: AudioBuffer;
  width: number; height: number; duration: number; peaks: Float32Array;
};
type Output = StickerResult & {name: string; webpUrl: string; oggUrl: string};
type Busy = {message: string; fraction: number | null};

// Sites whose bookmarklets hand video over to this page, and the origins they post from.
const HANDOFF = {
  instagram: {origins: ['https://www.instagram.com'], name: 'Instagram', button: 'Grab Reel', thing: 'an Instagram Reel'},
  youtube: {origins: ['https://www.youtube.com', 'https://m.youtube.com'], name: 'YouTube', button: 'Grab YouTube', thing: 'a YouTube video'}
} as const;
const MAX_FILE = 500 * 1024 * 1024;

function slug(value: string) {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 48) || 'sticker';
}

async function readJson(response: Response) {
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || `Request failed (${response.status})`);
  return data;
}

async function download(url: string, onBytes: (received: number, total: number) => void) {
  const response = await fetch(url);
  if (!response.ok || !response.body) await readJson(response);
  const total = Number(response.headers.get('x-track-length')) || 0;
  const reader = response.body!.getReader();
  const parts: Uint8Array[] = [];
  let received = 0;
  for (;;) {
    const {value, done} = await reader.read();
    if (done) break;
    parts.push(value);
    received += value.length;
    onBytes(received, total);
  }
  if (!received) throw new Error('The download was empty. Try again');
  return new Blob(parts as BlobPart[]).arrayBuffer();
}

export function Studio() {
  const [tab, setTab] = useState<Tab>('youtube');
  const [link, setLink] = useState('');
  const [media, setMedia] = useState<Media | null>(null);
  const [busy, setBusy] = useState<Busy | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [start, setStart] = useState(0);
  const [end, setEnd] = useState(5);
  const [crop, setCrop] = useState<Crop>({x: 0, y: 0, w: 1, h: 1});
  const [square, setSquare] = useState(true);
  const [playhead, setPlayhead] = useState<number | null>(null);
  const [playing, setPlaying] = useState(false);
  const [output, setOutput] = useState<Output | null>(null);
  const [stale, setStale] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const videoRef = useRef<HTMLVideoElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const playback = useRef<{context: AudioContext; frame: number} | null>(null);
  const soundRef = useRef<HTMLAudioElement>(null);

  // ---------- loading ----------
  const loadMedia = useCallback(async (video: ArrayBuffer, extraAudio: ArrayBuffer | null, name: string,
    videoSoundFirst = false) => {
    setBusy({message: 'Reading the video…', fraction: null});
    setError(null);
    const url = URL.createObjectURL(new Blob([video]));
    try {
      const probe = document.createElement('video');
      probe.muted = true;
      probe.preload = 'auto';
      await loadVideoElement(url, probe);
      const {videoWidth: width, videoHeight: height, duration} = probe;
      probe.removeAttribute('src');
      probe.load();
      setBusy({message: 'Reading the sound…', fraction: null});
      let audio: AudioBuffer | null = null;
      const sources = !extraAudio ? [video] : videoSoundFirst ? [video, extraAudio] : [extraAudio, video];
      for (const source of sources) {
        try { audio = await decodeAudio(source); break; } catch { /* try the next track */ }
      }
      if (!audio) throw new Error('This video has no sound we can read. Sound stickers need audio');
      const length = Math.min(duration, audio.duration);
      if (length < 1) throw new Error('This video is shorter than one second');
      setMedia(previous => {
        if (previous) URL.revokeObjectURL(previous.url);
        return {name, url, video, audio: audio!, width, height, duration: length, peaks: computePeaks(audio!)};
      });
      setStart(0);
      setEnd(Math.min(5, length));
      setCrop(squareCrop(width, height));
      setSquare(true);
      setStale(true);
      setBusy(null);
    } catch (problem) {
      URL.revokeObjectURL(url);
      setBusy(null);
      setError((problem as Error).message);
    }
  }, []);

  const loadYouTube = async () => {
    if (!link.trim()) return;
    setError(null);
    setBusy({message: 'Asking YouTube for the video…', fraction: null});
    try {
      const info = await readJson(await fetch(`/api/youtube?url=${encodeURIComponent(link.trim())}`));
      const received = {video: 0, audio: 0};
      const totals = {video: 0, audio: 0};
      const report = (kind: 'video' | 'audio') => (got: number, total: number) => {
        received[kind] = got;
        totals[kind] = total;
        const all = totals.video + totals.audio;
        const sum = received.video + received.audio;
        setBusy({
          message: `Downloading ${info.height ? info.height + 'p ' : ''}video… ${(sum / 1e6).toFixed(1)} MB`,
          fraction: all ? Math.min(1, sum / (info.bytes || all)) : null
        });
      };
      const [video, audio] = await Promise.all([
        download(`/api/youtube?id=${info.id}&track=video`, report('video')),
        info.separateAudio ? download(`/api/youtube?id=${info.id}&track=audio`, report('audio')) : null
      ]);
      await loadMedia(video, audio, info.title);
    } catch (problem) {
      setBusy(null);
      setError((problem as Error).message);
    }
  };

  const loadInstagram = async () => {
    setError(null);
    setBusy({message: 'Asking Instagram for the Reel…', fraction: null});
    try {
      const info = await readJson(await fetch(`/api/instagram?url=${encodeURIComponent(link.trim())}`));
      const media = (url: string) => `/api/media?u=${encodeURIComponent(url)}`;
      const [video, audio] = await Promise.all([
        download(media(info.video), (got, total) => setBusy({
          message: `Downloading the Reel… ${(got / 1e6).toFixed(1)} MB`, fraction: total ? got / total : null
        })),
        // A spare sound track, used only if the main file turns out to be silent.
        info.audio ? download(media(info.audio), () => {}).catch(() => null) : null
      ]);
      await loadMedia(video, audio, info.title || `reel-${info.id}`, true);
    } catch (problem) {
      setBusy(null);
      setError((problem as Error).message);
    }
  };

  const loadLink = () => {
    const value = link.trim();
    if (!value) return;
    if (/^https?:\/\/([\w-]+\.)?instagram\.com\//i.test(value)) {
      setTab('instagram');
      void loadInstagram();
    } else {
      setTab('youtube');
      void loadYouTube();
    }
  };

  const loadFile = async (file: File | undefined) => {
    if (!file) return;
    if (!file.type.startsWith('video/') && !/\.(mp4|mov|webm|mkv|m4v)$/i.test(file.name)) {
      setError('Choose a video file (MP4, MOV or WebM)');
      return;
    }
    if (file.size > MAX_FILE) {
      setError('That file is over 500 MB. Trim it first or use a smaller copy');
      return;
    }
    setBusy({message: 'Opening the file…', fraction: null});
    await loadMedia(await file.arrayBuffer(), null, file.name.replace(/\.[^.]+$/, ''));
  };

  // Bookmarklet hand-off: Grab Reel / Grab YouTube open this page and post the video's bytes.
  useEffect(() => {
    const from = new URLSearchParams(location.search).get('from');
    if (from !== 'instagram' && from !== 'youtube') return;
    const site = HANDOFF[from];
    const origins: readonly string[] = site.origins;
    setTab(from);
    if (!window.opener) {
      setError(`Open this from the ${site.button} bookmark while ${site.thing} is on screen`);
      return;
    }
    setBusy({message: `Waiting for the video from ${site.name}…`, fraction: null});
    let received = false;
    const ping = setInterval(() => {
      for (const origin of origins) {
        try { window.opener?.postMessage({type: 'audio-stickers:ready'}, origin); } catch { /* opener closed */ }
      }
    }, 400);
    const listen = (event: MessageEvent) => {
      if (!origins.includes(event.origin) || event.source !== window.opener) return;
      if (event.data?.type === 'audio-stickers:media' && !received && event.data.video instanceof ArrayBuffer) {
        received = true;
        clearInterval(ping);
        history.replaceState(null, '', '/');
        void loadMedia(event.data.video, event.data.audio instanceof ArrayBuffer ? event.data.audio : null,
          String(event.data.name || `${from}-video`));
      } else if (event.data?.type === 'audio-stickers:error') {
        clearInterval(ping);
        setBusy(null);
        setError(String(event.data.message || `${site.name} did not hand over the video`));
      }
    };
    window.addEventListener('message', listen);
    return () => { clearInterval(ping); window.removeEventListener('message', listen); };
  }, [loadMedia]);

  // ---------- preview ----------
  const stop = useCallback(() => {
    const current = playback.current;
    if (current) {
      cancelAnimationFrame(current.frame);
      void current.context.close();
      playback.current = null;
    }
    videoRef.current?.pause();
    setPlaying(false);
  }, []);

  const play = async () => {
    const video = videoRef.current;
    if (!media || !video) return;
    stop();
    const context = new AudioContext();
    const source = context.createBufferSource();
    source.buffer = media.audio;
    source.connect(context.destination);
    video.currentTime = start;
    await new Promise(resolve => video.addEventListener('seeked', resolve, {once: true}));
    // Start the sound once frames are actually moving, from wherever the video is.
    await video.play().catch(() => {});
    const at = Math.max(start, video.currentTime);
    source.start(context.currentTime, at, Math.max(0.05, end - at));
    const state = {context, frame: 0};
    playback.current = state;
    setPlaying(true);
    const tick = () => {
      if (playback.current !== state) return;
      setPlayhead(video.currentTime);
      if (video.currentTime >= end || video.ended) {
        stop();
        video.currentTime = start;
        setPlayhead(start);
        return;
      }
      state.frame = requestAnimationFrame(tick);
    };
    state.frame = requestAnimationFrame(tick);
  };

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.code !== 'Space' || !media) return;
      const target = event.target as HTMLElement;
      if (target.closest('input, textarea, button, a')) return;
      event.preventDefault();
      if (playing) stop(); else void play();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const changeTrim = (s: number, e: number, edge: 'start' | 'end' | 'move') => {
    stop();
    setStart(s);
    setEnd(e);
    setStale(true);
    const t = edge === 'end' ? Math.max(s, e - 0.04) : s;
    if (videoRef.current) videoRef.current.currentTime = t;
    setPlayhead(t);
  };

  const changeCrop = (next: Crop) => { setCrop(next); setStale(true); };

  // ---------- export ----------
  const make = async () => {
    if (!media) return;
    stop();
    setError(null);
    setBusy({message: 'Encoding the sound…', fraction: 0});
    try {
      const result = await makeSticker({
        video: media.video, audio: media.audio, start, end, crop,
        onProgress: fraction => setBusy({
          message: fraction < 0.5 ? 'Reading frames…' : 'Fitting it under 500 KB…', fraction
        })
      });
      const name = `${slug(media.name)}-${formatTime(start, false).replace(':', 'm')}s`;
      setOutput(previous => {
        if (previous) { URL.revokeObjectURL(previous.webpUrl); URL.revokeObjectURL(previous.oggUrl); }
        return {
          ...result, name,
          webpUrl: URL.createObjectURL(new Blob([result.webp], {type: 'image/webp'})),
          oggUrl: URL.createObjectURL(new Blob([result.ogg], {type: 'audio/ogg'}))
        };
      });
      setStale(false);
      void saveLatest({...result, name, createdAt: Date.now()}).catch(() => {});
    } catch (problem) {
      setError((problem as Error).message);
    } finally {
      setBusy(null);
    }
  };

  const saveBoth = () => {
    if (!output) return;
    for (const [href, ext] of [[output.webpUrl, 'webp'], [output.oggUrl, 'ogg']]) {
      const a = document.createElement('a');
      a.href = href;
      a.download = `${output.name}.${ext}`;
      a.click();
    }
  };

  const length = end - start;
  const editing = Boolean(media) && !busy;

  return (
    <div className="shell">
      <header className="masthead">
        <h1 className="wordmark">Audio Stickers</h1>
        <p>Cut 1–10 seconds of a YouTube video or Instagram Reel into a WhatsApp sticker with sound.</p>
      </header>

      <div className="workspace">
        <main>
          <div className="tabs" role="tablist">
            {([['youtube', 'YouTube'], ['instagram', 'Instagram Reel'], ['file', 'Video file']] as const).map(([id, label]) => (
              <button key={id} role="tab" aria-selected={tab === id} onClick={() => setTab(id)}>{label}</button>
            ))}
          </div>

          {(tab === 'youtube' || tab === 'instagram') && (
            <form className="row" onSubmit={event => { event.preventDefault(); loadLink(); }}>
              <input className="field" type="url" inputMode="url" value={link}
                placeholder={tab === 'youtube'
                  ? 'https://www.youtube.com/watch?v=… or a Shorts link'
                  : 'https://www.instagram.com/reel/…'}
                onChange={event => setLink(event.target.value)} disabled={Boolean(busy)} />
              <button className="btn" disabled={Boolean(busy) || !link.trim()}>Load</button>
            </form>
          )}

          {tab === 'youtube' && (
            <details className="hint" open={Boolean(error && /Grab YouTube/.test(error))}>
              <summary>YouTube refused the link?</summary>
              <p style={{margin: '8px 0 0'}}>
                YouTube blocks cloud servers, so links can fail here. Drag <Bookmarklet file="youtube" label="Grab YouTube" /> to
                your bookmarks bar, open the video on youtube.com, and click it. The video then downloads in your own
                browser, with no sign-in, and opens here.
              </p>
            </details>
          )}

          {tab === 'instagram' && (
            <details className="hint">
              <summary>Instagram refused the link?</summary>
              <p style={{margin: '8px 0 0'}}>
                Instagram sometimes blocks servers. Drag <Bookmarklet file="instagram" label="Grab Reel" /> to your
                bookmarks bar, open the Reel on instagram.com, and click it. The Reel then downloads in your own browser
                and opens here.
              </p>
            </details>
          )}

          {tab === 'file' && (
            <div className="drop" data-over={dragOver} onClick={() => fileRef.current?.click()}
              onDragOver={event => { event.preventDefault(); setDragOver(true); }}
              onDragLeave={() => setDragOver(false)}
              onDrop={event => { event.preventDefault(); setDragOver(false); void loadFile(event.dataTransfer.files[0]); }}>
              <div>Drop a video here, or click to choose one.<br /><span className="fineprint">MP4, MOV or WebM. It stays on your device.</span></div>
              <input ref={fileRef} type="file" accept="video/*" hidden onChange={event => void loadFile(event.target.files?.[0])} />
            </div>
          )}

          <div style={{marginTop: 24}}>
            {media && <p className="title" title={media.name}>{media.name}</p>}
            <CropStage url={media?.url ?? null} videoRef={videoRef} crop={crop} square={square} onCrop={changeCrop}
              size={media ? {width: media.width, height: media.height} : null}>
              {busy ? busy.message : 'Load a video to start. You will pick the part and the crop here.'}
            </CropStage>

            {media && (
              <>
                <div className="toolbar">
                  <button className="btn small" onClick={() => playing ? stop() : void play()} disabled={!editing}>
                    {playing ? 'Stop' : 'Play selection'}
                  </button>
                  <span className="spacer" />
                  <label className="toggle">
                    <input type="checkbox" checked={square} onChange={event => {
                      setSquare(event.target.checked);
                      if (event.target.checked) changeCrop(squareCrop(media.width, media.height, crop));
                    }} /> Square crop
                  </label>
                  <button className="btn quiet small" onClick={() => { setSquare(true); changeCrop(squareCrop(media.width, media.height)); }}>
                    Centre square
                  </button>
                  <button className="btn quiet small" onClick={() => { setSquare(false); changeCrop({x: 0, y: 0, w: 1, h: 1}); }}>
                    Whole frame
                  </button>
                </div>
                <Timeline duration={media.duration} peaks={media.peaks} start={start} end={end}
                  playhead={playhead} onChange={changeTrim} />
                <div className="readout">
                  <div><label>Start</label><span className="time">{formatTime(start)}</span></div>
                  <div><label>End</label><span className="time">{formatTime(end)}</span></div>
                  <div><label>Length</label><span className="big time">{length.toFixed(2)} s</span></div>
                  <p className="fineprint" style={{margin: 0}}>
                    Drag the blue handles or the band. Arrow keys nudge a focused handle by 0.1 s, with Shift by 1 s. Space plays.
                  </p>
                </div>
              </>
            )}
          </div>
        </main>

        <aside className="side">
          <section>
            <h2>Sticker</h2>
            <div className="checker" onClick={() => {
              const sound = soundRef.current;
              if (sound) { sound.currentTime = 0; void sound.play(); }
            }} title={output ? 'Click to hear it' : undefined}>
              {output
                ? <img src={output.webpUrl} alt="Your animated sticker" />
                : <span className="placeholder">Your 512 × 512 sticker shows here. Areas outside a non-square crop stay transparent.</span>}
            </div>
            {output && <audio ref={soundRef} src={output.oggUrl} preload="auto" />}

            <div style={{marginTop: 16}} className="stack">
              <button className="btn" onClick={make} disabled={!editing || length > MAX_CLIP + 1e-6}>
                {output && !stale ? 'Make it again' : 'Make sticker'}
              </button>
            </div>
            {busy && (
              <>
                <div className="status">{busy.message}</div>
                <div className="progress"><div style={{width: `${Math.round((busy.fraction ?? 0.08) * 100)}%`}} /></div>
              </>
            )}
            {error && <div className="status" data-tone="error" role="alert">{error}</div>}
            {output && stale && !busy && <div className="status">You changed the clip or crop. Make it again to update.</div>}

            {output && (
              <>
                <div className="sizes">
                  <span>Sticker</span><meter min={0} max={WEBP_LIMIT} value={output.webp.byteLength} />
                  <span className="mono">{(output.webp.byteLength / 1000).toFixed(0)} / 500 KB</span>
                  <span>Sound</span><meter min={0} max={OGG_LIMIT} value={output.ogg.byteLength} />
                  <span className="mono">{(output.ogg.byteLength / 1000).toFixed(0)} / 1000 KB</span>
                </div>
                <div className="stack">
                  <button className="btn" onClick={saveBoth}>Download sticker + sound</button>
                  <div className="row">
                    <a className="btn quiet small" style={{flex: 1}} href={output.webpUrl} download={`${output.name}.webp`}>.webp only</a>
                    <a className="btn quiet small" style={{flex: 1}} href={output.oggUrl} download={`${output.name}.ogg`}>.ogg only</a>
                  </div>
                </div>
              </>
            )}
          </section>

          <section>
            <h2>Send it to WhatsApp with sound</h2>
            <p className="fineprint" style={{marginTop: 0}}>
              WhatsApp links the sound to the sticker when it is sent, so the .webp on its own arrives silent.
              To send both together from WhatsApp Web:
            </p>
            <ol className="steps fineprint">
              <li>Drag <Bookmarklet file="whatsapp" label="Send sticker" /> to your bookmarks bar.</li>
              <li>Open a chat on web.whatsapp.com and click <strong>Send sticker</strong>.</li>
              <li>In the window that opens, send your latest sticker to that chat or to yourself.</li>
            </ol>
            <p className="fineprint">This uses WhatsApp Web’s own internal send functions, which can change when WhatsApp updates.</p>
          </section>
        </aside>
      </div>

      <footer className="credits">
        Based on <a href="https://github.com/Vishal-770/whatsapp-audio-stickers" target="_blank" rel="noreferrer">
        whatsapp-audio-stickers</a> by <a href="https://github.com/Vishal-770" target="_blank" rel="noreferrer">Vishal-770</a>,
        whose Chrome extension worked out the sound-sticker format and the WhatsApp Web send method used here.
        Video lookup by <a href="https://github.com/LuanRT/YouTube.js" target="_blank" rel="noreferrer">YouTube.js</a> and{' '}
        <a href="https://github.com/yt-dlp/yt-dlp" target="_blank" rel="noreferrer">yt-dlp</a>.
      </footer>
    </div>
  );
}
