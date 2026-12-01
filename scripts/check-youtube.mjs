// Lists which YouTube clients return a playable stream for a video id, from this machine.
// Usage: node --max-http-header-size=65536 scripts/check-youtube.mjs <videoId>
import vm from 'node:vm';
import {Innertube, Platform, UniversalCache} from 'youtubei.js';
Platform.shim.eval = (data, env) => vm.runInNewContext(
  `(function(){${data.output}\nreturn process(${JSON.stringify(env.n ?? '')}, ${JSON.stringify(env.sp ?? '')}, ${JSON.stringify(env.sig ?? '')})})()`,
  {}, {timeout: 5000});
const id = process.argv[2] || 'jNQXAC9IVRw';
const yt = await Innertube.create({cache: new UniversalCache(false), generate_session_locally: true});
for (const client of ['ANDROID_VR', 'IOS', 'TV', 'TV_SIMPLY', 'WEB_EMBEDDED', 'MWEB', 'WEB']) {
  try {
    const info = await yt.getBasicInfo(id, {client});
    const fmts = [...(info.streaming_data?.formats ?? []), ...(info.streaming_data?.adaptive_formats ?? [])];
    const status = info.playability_status?.status;
    const f = fmts.find(f => f.has_audio && f.has_video) ?? fmts[0];
    let url = f && (f.url || await f.decipher(yt.session.player));
    let code = '-';
    if (url) { const r = await fetch(url, {headers: {range: 'bytes=0-1023'}}); code = r.status; }
    console.log(client, status, 'formats', fmts.length, 'itags', fmts.map(f => f.itag).join(','), 'fetch', code);
  } catch (e) { console.log(client, 'ERR', e.message.slice(0, 120)); }
}
