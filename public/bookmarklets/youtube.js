// YouTube half of the "Grab video" bookmarklet. Runs on a YouTube video or Shorts page in the
// person's own browser, downloads the video there (YouTube blocks cloud servers,
// not people's own connections), and hands the bytes to the Audio Stickers window
// it opens. No sign-in is used: requests go out without cookies. `APP` (the app's
// origin) is defined by the wrapper the app builds around this file.
const TAG = 'audio-stickers';
const MAX_BYTES = 150 * 1024 * 1024;
const CHUNK = 4 * 1024 * 1024;
const say = (message, done) => {
  let box = document.getElementById(TAG + '-toast');
  if (!box) {
    box = document.createElement('div');
    box.id = TAG + '-toast';
    box.style.cssText = 'position:fixed;z-index:2147483647;left:16px;bottom:16px;max-width:360px;' +
      'padding:12px 14px;background:#161616;color:#fff;font:14px/1.4 system-ui,sans-serif;border-radius:4px;' +
      'box-shadow:0 2px 12px rgba(0,0,0,.3)';
    document.body.append(box);
  }
  box.textContent = message;
  if (done) setTimeout(() => box.remove(), 6000);
};

function videoId() {
  const valid = id => id && /^[\w-]{11}$/.test(id) ? id : null;
  if (location.pathname === '/watch') return valid(new URLSearchParams(location.search).get('v'));
  return valid((location.pathname.match(/^\/(?:shorts|live|embed)\/([\w-]{11})/) || [])[1]);
}

// App clients whose answers carry plain stream URLs (no signature to decipher).
const CLIENTS = [
  {clientName: 'ANDROID_VR', clientVersion: '1.62.27', deviceMake: 'Oculus', deviceModel: 'Quest 3',
    androidSdkVersion: 32, osName: 'Android', osVersion: '12L',
    userAgent: 'com.google.android.apps.youtube.vr.oculus/1.62.27 (Linux; U; Android 12L; eureka-user Build/SQ3A.220605.009.A1) gzip'},
  {clientName: 'IOS', clientVersion: '20.10.4', deviceMake: 'Apple', deviceModel: 'iPhone16,2',
    osName: 'iPhone', osVersion: '18.3.2.22D82',
    userAgent: 'com.google.ios.youtube/20.10.4 (iPhone16,2; U; CPU iOS 18_3_2 like Mac OS X;)'}
];

const isAvc = f => f.mimeType.startsWith('video/mp4') && f.mimeType.includes('avc1');
const bytesOf = f => Number(f.contentLength) || 0;

function choose(formats) {
  const usable = formats.filter(f => f.url && (!bytesOf(f) || bytesOf(f) <= MAX_BYTES));
  const audio = usable
    .filter(f => f.mimeType.startsWith('audio/mp4'))
    .sort((a, b) => a.bitrate - b.bitrate)
    .find(f => f.bitrate >= 90000);
  const video = usable
    .filter(f => isAvc(f) && !f.audioQuality && (f.height || 0) <= 720)
    .sort((a, b) => (b.height || 0) - (a.height || 0))[0];
  if (audio && video) return {video, audio};
  const muxed = usable.find(f => isAvc(f) && f.audioQuality);
  return muxed ? {video: muxed, audio: null} : null;
}

async function lookup(id) {
  let reason = '';
  for (const client of CLIENTS) {
    try {
      const response = await fetch('/youtubei/v1/player?prettyPrint=false', {
        method: 'POST', credentials: 'omit', headers: {'content-type': 'application/json'},
        body: JSON.stringify({
          videoId: id, contentCheckOk: true, racyCheckOk: true,
          context: {client: {...client, hl: 'en', gl: 'US'}}
        })
      });
      const data = await response.json();
      const status = data.playabilityStatus || {};
      if (status.status !== 'OK') { reason = status.reason || reason; continue; }
      if (data.videoDetails && data.videoDetails.isLive) throw new Error('Live streams are not supported');
      const stream = data.streamingData || {};
      const plan = choose([...(stream.formats || []), ...(stream.adaptiveFormats || [])]);
      if (plan) return {plan, title: (data.videoDetails && data.videoDetails.title) || 'youtube-' + id};
    } catch (error) {
      if (/Live streams/.test(error.message)) throw error;
    }
  }
  throw new Error(reason ? 'YouTube: ' + reason : 'YouTube would not share this video. It may be private or age-restricted');
}

// googlevideo slows down long single responses, so fetch in ranges.
async function download(format, label, progress) {
  const total = bytesOf(format);
  const parts = [];
  let offset = 0;
  for (;;) {
    const end = total ? Math.min(total, offset + CHUNK) - 1 : offset + CHUNK - 1;
    const response = await fetch(format.url + '&range=' + offset + '-' + end, {credentials: 'omit'});
    if (!response.ok) {
      if (offset && (response.status === 416)) break;
      throw new Error('YouTube refused the ' + label + ' download (' + response.status + ')');
    }
    const part = new Uint8Array(await response.arrayBuffer());
    if (!part.length) break;
    parts.push(part);
    offset += part.length;
    progress(label, offset, total);
    if (offset > MAX_BYTES) throw new Error('This video is too large');
    if (total ? offset >= total : part.length < CHUNK) break;
  }
  return new Blob(parts).arrayBuffer();
}

(async () => {
  if (!/(^|\.)youtube\.com$/.test(location.hostname)) {
    say('Open a YouTube video or Instagram Reel first, then click Grab video again.', true);
    return;
  }
  const id = videoId();
  if (!id) {
    say('Open the video on its own page (a /watch or /shorts link), then click Grab video.', true);
    return;
  }
  // Open the app now, while the click still counts as a user gesture.
  const app = window.open(APP + '/?from=youtube', 'audio-stickers');
  let ready = false;
  let payload = null;
  const deliver = () => {
    if (!ready || !payload || !app) return;
    const transfer = [payload.video, payload.audio].filter(Boolean);
    app.postMessage({type: TAG + ':media', ...payload}, APP, transfer);
    payload = null;
    say('Sent to Audio Stickers.', true);
  };
  addEventListener('message', event => {
    if (event.origin !== APP || event.source !== app || event.data?.type !== TAG + ':ready') return;
    ready = true;
    deliver();
  });
  try {
    say('Finding the video…');
    const {plan, title} = await lookup(id);
    const got = {video: 0, audio: 0};
    const progress = (label, received) => {
      got[label] = received;
      say('Downloading… ' + ((got.video + got.audio) / 1e6).toFixed(1) + ' MB');
    };
    const [video, audio] = await Promise.all([
      download(plan.video, 'video', progress),
      plan.audio ? download(plan.audio, 'audio', progress) : null
    ]);
    payload = {video, audio, name: title, source: 'youtube'};
    say('Handing over to Audio Stickers…');
    deliver();
  } catch (error) {
    say((error && error.message) || 'Something went wrong', true);
    if (app) app.postMessage({type: TAG + ':error', message: String(error && error.message)}, APP);
  }
})();
