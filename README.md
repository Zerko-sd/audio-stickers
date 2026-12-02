# Audio Stickers

A Next.js app for Vercel that cuts 1–10 seconds of a **YouTube video** or **Instagram Reel** (or any video file) into a WhatsApp sticker with sound.

- **Trim:** drag the yellow handles on the zoomed timeline. The strip above it jumps anywhere in long videos. Arrow keys nudge by 0.1 s, Shift+arrow by 1 s, and Space plays the selection.
- **Crop:** drag or resize the box on the video. Square crop is on by default. *Whole frame* keeps the full picture, with transparent bars in the sticker.
- **Export:** *Make sticker* builds a 512 × 512 animated WebP (≤ 500 KB, quality steps down automatically to fit) and a mono Ogg Opus clip (≤ 1 MB). Download them together or separately.

All conversion runs in the browser with WebCodecs and Canvas, so you need Chrome, Edge or Brave. The server only fetches the video.

## Sources

**Grab video (the main way).** Drag the *Grab video* button to your bookmarks bar once. Then open a video on youtube.com or a Reel on instagram.com and click the bookmark. The video downloads in your own browser, with no sign-in, and opens in Audio Stickers. YouTube and Instagram block cloud servers like Vercel's, but not people's own connections, so this works where pasting a link does not.

- On YouTube, `public/bookmarklets/youtube.js` asks youtube.com for the video's streams without cookies and downloads H.264 ≤ 720p video plus AAC audio.
- On Instagram, `public/bookmarklets/instagram.js` reads the Reel's video from the page.
- `lib/bookmarklet.ts` joins both into one bookmark that runs the half matching the page.

| Fallback | How it loads |
| --- | --- |
| Paste a link | YouTube links go through `/api/youtube` ([youtubei.js](https://github.com/LuanRT/YouTube.js)); Instagram links through `api/instagram.py` ([yt-dlp](https://github.com/yt-dlp/yt-dlp)) and the `/api/media` CDN relay. Works locally; often blocked on Vercel. |
| Video file | Drop or pick an MP4, MOV or WebM file. It stays on your device. |

## Sending with sound

A `.webp` sent on its own arrives as a silent sticker, because WhatsApp attaches the sound when the sticker is sent. The **Send sticker** bookmarklet opens a small Audio Stickers window from WhatsApp Web, and that window sends your latest sticker with its sound to the open chat or to yourself. It uses WhatsApp Web's internal media functions (the same approach as [whatsapp-audio-stickers](https://github.com/Vishal-770/whatsapp-audio-stickers)), which can break when WhatsApp updates.

## Develop

```sh
npm install
npm run dev        # http://localhost:3000
pip install -r requirements.txt && python scripts/dev-instagram.py   # Instagram resolver for dev, port 3312
npm test           # MP4 reader vs ffprobe, bookmarklet syntax (needs ffmpeg on PATH)
python -m unittest tests/test_instagram.py   # Instagram link checks
```

## Deploy to Vercel

Import the folder as a Vercel project (framework: Next.js), or run `npx vercel`. No environment variables are needed.

**From Vercel's servers:** YouTube and Instagram both block datacenter IPs, which is why Grab video is the main way in. `scripts/check-youtube.mjs` shows which YouTube clients work from a given machine. yt-dlp is unpinned in `requirements.txt`, so redeploying picks up its latest Instagram fixes.

## Layout

- `components/Studio.tsx`: sources, preview playback, export
- `components/CropStage.tsx`, `components/Timeline.tsx`: the crop box and the trim timeline
- `lib/sticker/`: `convert.ts` (frames, size fitting), `mp4.ts` (progressive and fragmented MP4 → WebCodecs), `webp.ts` (animated WebP + WhatsApp EXIF), `ogg.ts` (Ogg Opus)
- `lib/server/youtube.ts`, `app/api/youtube/route.ts`: YouTube lookup and streaming
- `api/instagram.py`, `app/api/media/route.ts`: Instagram lookup (yt-dlp) and the CDN relay
- `public/bookmarklets/`, `lib/bookmarklet.ts`: Grab video (YouTube + Instagram) and Send sticker
- `app/send/page.tsx`: the window the Send sticker bookmarklet opens

## Credits

- **[whatsapp-audio-stickers](https://github.com/Vishal-770/whatsapp-audio-stickers) by [Vishal-770](https://github.com/Vishal-770).** This app is a web version of that Chrome extension. It follows the extension's approach: the animated WebP with WhatsApp's sticker EXIF and `sound-sha256` link, the Ogg Opus sound clip, the step-down to fit 500 KB, and the WhatsApp Web send method in `public/bookmarklets/whatsapp.js`. The code here was rewritten in TypeScript, with YouTube, Instagram links, cropping and the zoomed timeline added.
- The extension in turn credits the [WhatsApp Web sound-sticker sender](https://github.com/xaviermsd/whatsapp-audio-stickers-india/blob/main/extension/wa/sender.js) and the [sound-sticker message format and audio sidecar](https://github.com/coelhobugado/whatsapp-figurinhas-com-som/blob/main/src/sound-sticker.ts).
- Video lookup uses [YouTube.js](https://github.com/LuanRT/YouTube.js) and [yt-dlp](https://github.com/yt-dlp/yt-dlp).
- Colours from The DAO Community's palette.
