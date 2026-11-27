import type { IncomingMessage, ServerResponse } from 'http';
import { handleApiRequest } from './apiRouter';

export const config = {
  maxDuration: 60,
};

export default async function handler(req: IncomingMessage, res: ServerResponse) {
  try {
    const rawHeaders = (req as any).headers || {};
    const matchedPath = rawHeaders['x-matched-path'];
    const reqQuery = ((req as any).query || {}) as Record<string, unknown>;
    const queryPath = reqQuery.path;

    // Preserve all query parameters (e.g., ?lat=...&lng=...&radius=...) across Vercel rewrites
    const originalUrl = req.url || '';
    const qIdx = originalUrl.indexOf('?');
    const searchParams = new URLSearchParams(qIdx >= 0 ? originalUrl.slice(qIdx + 1) : '');
    searchParams.delete('path');

    for (const [key, val] of Object.entries(reqQuery)) {
      if (key === 'path' || val === undefined || searchParams.has(key)) continue;
      if (Array.isArray(val)) {
        if (val.length > 0) searchParams.set(key, String(val[0]));
      } else {
        searchParams.set(key, String(val));
      }
    }
    const querySuffix = searchParams.toString() ? `?${searchParams.toString()}` : '';

    let basePath = originalUrl.split('?')[0] || '/api';
    if (typeof matchedPath === 'string' && matchedPath.startsWith('/api/')) {
      basePath = matchedPath.split('?')[0];
    } else if (queryPath) {
      const segments = Array.isArray(queryPath) ? queryPath.join('/') : String(queryPath);
      basePath = '/api/' + segments.replace(/^\/+/, '');
    } else if (!basePath.startsWith('/api/')) {
      basePath = '/api' + (basePath.startsWith('/') ? basePath : '/' + basePath);
    }

    req.url = basePath + querySuffix;

    const handled = await handleApiRequest(req, res);
    if (!handled && !res.headersSent) {
      res.statusCode = 404;
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ error: 'API route not found', url: req.url }));
    }
  } catch (error: any) {
    console.error('Vercel API Handler Error:', error);
    if (!res.headersSent) {
      res.statusCode = 500;
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ error: error?.message || 'Internal Server Error' }));
    }
  }
}
