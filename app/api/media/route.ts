// GET /api/media?u=<url> streams a video or audio file from Instagram's CDN.
// Browsers cannot read those files directly (no CORS), so this relays them.
// Only Instagram/Facebook CDN hosts are allowed, so it is not an open proxy.
export const runtime = 'nodejs';
export const maxDuration = 60;

const ALLOWED = /(^|\.)(cdninstagram\.com|fbcdn\.net)$/;
const MAX_BYTES = 150 * 1024 * 1024;

export async function GET(request: Request) {
  let target: URL;
  try {
    target = new URL(new URL(request.url).searchParams.get('u') ?? '');
  } catch {
    return Response.json({error: 'Missing media link'}, {status: 400});
  }
  const allowed = (url: URL) => url.protocol === 'https:' && ALLOWED.test(url.hostname);
  if (!allowed(target)) return Response.json({error: 'That media host is not allowed'}, {status: 400});

  // The CDN redirects between its own hosts. Follow by hand so every hop is checked.
  let upstream: Response | null = null;
  for (let hop = 0; hop < 4; hop++) {
    upstream = await fetch(target, {
      redirect: 'manual',
      cache: 'no-store',
      headers: {'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0 Safari/537.36'}
    }).catch(() => null);
    const location = upstream && upstream.status >= 300 && upstream.status < 400 && upstream.headers.get('location');
    if (!location) break;
    void upstream!.body?.cancel().catch(() => {}); // awaiting this can hang on a redirect body
    target = new URL(location, target);
    if (!allowed(target)) return Response.json({error: 'That media host is not allowed'}, {status: 400});
    upstream = null;
  }
  if (!upstream || !upstream.ok || !upstream.body) {
    return Response.json({error: 'Instagram did not send the file. The link may have expired, load the Reel again'},
      {status: 502});
  }
  const length = Number(upstream.headers.get('content-length')) || 0;
  if (length > MAX_BYTES) return Response.json({error: 'That video is too large'}, {status: 413});
  const headers: Record<string, string> = {
    'content-type': upstream.headers.get('content-type') ?? 'application/octet-stream',
    'cache-control': 'no-store'
  };
  if (length) headers['x-track-length'] = String(length);
  return new Response(upstream.body, {headers});
}
