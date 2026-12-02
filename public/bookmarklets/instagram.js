// Instagram half of the "Grab video" bookmarklet. Runs on an Instagram Reel or video post in the
// person's own browser, downloads that post's video there, and hands the bytes to
// the Audio Stickers window it opens. `APP` (the app's origin) is defined by the
// wrapper the app builds around this file.
const TAG = 'audio-stickers';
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
const codeFrom = path => (path.match(/^\/(?:p|tv|(?:[\w.]+\/)?reels?)\/([\w-]+)\/?$/) || [])[1];
const allowed = value => {
  try {
    const url = new URL(value, location.href);
    return url.protocol === 'https:' && /(^|\.)(instagram\.com|cdninstagram\.com|fbcdn\.net)$/.test(url.hostname)
      ? url.href : null;
  } catch { return null; }
};

function dash(manifest) {
  const media = {};
  if (typeof manifest !== 'string') return media;
  const xml = new DOMParser().parseFromString(manifest, 'application/xml');
  for (const set of xml.getElementsByTagNameNS('*', 'AdaptationSet')) {
    const reps = [...set.getElementsByTagNameNS('*', 'Representation')]
      .sort((a, b) => Number(b.getAttribute('bandwidth')) - Number(a.getAttribute('bandwidth')));
    for (const rep of reps) {
      const kind = set.getAttribute('contentType') ||
        (rep.getAttribute('mimeType') || set.getAttribute('mimeType') || '').split('/')[0];
      if ((kind !== 'video' && kind !== 'audio') || media[kind]) continue;
      const base = [...rep.children].find(node => node.localName === 'BaseURL');
      const url = base && allowed(base.textContent.trim());
      if (url) media[kind] = url;
    }
  }
  return media;
}

// Instagram embeds post data as JSON in the page. Find the entry for this shortcode.
function scan(root, code) {
  for (const script of root.querySelectorAll('script[type="application/json"]')) {
    const json = script.textContent;
    if (!json.includes(code) || !/video_versions|video_dash_manifest/.test(json)) continue;
    let value;
    try { value = JSON.parse(json); } catch { continue; }
    const pending = [value];
    while (pending.length) {
      const item = pending.pop();
      if (!item || typeof item !== 'object') continue;
      if (item.code === code || item.shortcode === code) {
        const urls = (Array.isArray(item.video_versions) ? item.video_versions : [])
          .map(version => allowed(version && version.url)).filter(Boolean);
        const tracks = dash(item.video_dash_manifest);
        if (urls.length || tracks.video) return {urls, dash: tracks};
      }
      for (const child of Object.values(item)) if (child && typeof child === 'object') pending.push(child);
    }
  }
  const meta = root.querySelector('meta[property="og:video:secure_url"], meta[property="og:video"]');
  const url = meta && allowed(meta.getAttribute('content'));
  return url ? {urls: [url], dash: {}} : null;
}

async function locate(code) {
  const here = scan(document, code);
  if (here) return here;
  const response = await fetch(new URL(location.pathname, location.origin), {
    credentials: 'same-origin', cache: 'no-store', headers: {Accept: 'text/html'}
  });
  const template = document.createElement('template');
  template.innerHTML = await response.text();
  return scan(template.content, code);
}

async function download(url, label) {
  const response = await fetch(url, {credentials: 'omit'});
  if (!response.ok || !response.body) throw new Error('Instagram refused the download');
  const total = Number(response.headers.get('content-length')) || 0;
  const reader = response.body.getReader();
  const parts = [];
  let received = 0;
  for (;;) {
    const {value, done} = await reader.read();
    if (done) break;
    parts.push(value);
    received += value.length;
    if (received > 150 * 1024 * 1024) throw new Error('This video is too large');
    say(`Downloading ${label}… ${total ? Math.round(100 * received / total) + '%' : (received / 1e6).toFixed(1) + ' MB'}`);
  }
  return new Blob(parts).arrayBuffer();
}

(async () => {
  if (!/(^|\.)instagram\.com$/.test(location.hostname)) {
    say('Open a YouTube video or Instagram Reel first, then click Grab video again.', true);
    return;
  }
  const code = codeFrom(location.pathname);
  if (!code) {
    say('Open the Reel on its own page (the link should contain /reel/ or /p/), then click Grab video.', true);
    return;
  }
  // Open the app now, while the click still counts as a user gesture.
  const app = window.open(APP + '/?from=instagram', 'audio-stickers');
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
    const media = await locate(code);
    if (!media) throw new Error('No video found. Start the Reel playing, then try again');
    const videoUrl = media.urls[0] || media.dash.video;
    const video = await download(videoUrl, 'video');
    const audio = media.dash.audio ? await download(media.dash.audio, 'sound').catch(() => null) : null;
    payload = {video, audio, name: 'reel-' + code, source: 'instagram'};
    say('Handing over to Audio Stickers…');
    deliver();
  } catch (error) {
    say((error && error.message) || 'Something went wrong', true);
    if (app) app.postMessage({type: TAG + ':error', message: String(error && error.message)}, APP);
  }
})();
