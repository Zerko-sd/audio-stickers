// GET /api/youtube?url=…               → JSON about the video
// GET /api/youtube?id=…&track=video|audio → the track's bytes
import {youtubeId, youtubeInfo, youtubeTrack, YouTubeError} from '@/lib/server/youtube';

export const runtime = 'nodejs';
export const maxDuration = 60;

function failure(error: unknown) {
  const status = error instanceof YouTubeError ? error.status : 502;
  const message = error instanceof YouTubeError ? error.message : 'Could not reach YouTube. Try again';
  if (!(error instanceof YouTubeError)) console.error(error);
  return Response.json({error: message}, {status});
}

export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const track = params.get('track');
  const id = params.get('id') ?? youtubeId(params.get('url') ?? '');
  if (!id || !/^[\w-]{11}$/.test(id)) {
    return Response.json({error: 'Paste a YouTube video or Shorts link'}, {status: 400});
  }
  try {
    if (!track) return Response.json(await youtubeInfo(id));
    if (track !== 'video' && track !== 'audio') {
      return Response.json({error: 'Unknown track'}, {status: 400});
    }
    const {body, length, mime} = await youtubeTrack(id, track);
    const headers: Record<string, string> = {'content-type': mime, 'cache-control': 'no-store'};
    if (length) headers['x-track-length'] = String(length);
    return new Response(body, {headers});
  } catch (error) {
    return failure(error);
  }
}
