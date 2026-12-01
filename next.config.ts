import type {NextConfig} from 'next';

// On Vercel, /api/instagram is the Python function in api/instagram.py.
// Locally, `python scripts/dev-instagram.py` serves it and this rewrite points there.
const instagramResolver = process.env.INSTAGRAM_RESOLVER ??
  (process.env.NODE_ENV === 'development' ? 'http://127.0.0.1:3312' : '');

const config: NextConfig = {
  // youtubei.js loads optional pieces at runtime; keep it out of the server bundle.
  serverExternalPackages: ['youtubei.js'],
  async rewrites() {
    return instagramResolver
      ? [{source: '/api/instagram', destination: `${instagramResolver}/api/instagram`}]
      : [];
  },
  async headers() {
    return [{
      source: '/bookmarklets/:file*',
      headers: [{key: 'cache-control', value: 'no-cache'}]
    }];
  }
};

export default config;
