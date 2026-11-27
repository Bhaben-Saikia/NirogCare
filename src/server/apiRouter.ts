/**
 * NirogCare Server - Unified API Router Middleware (`src/server/apiRouter.ts`)
 * Handles `/api/*` endpoints for Vite dev server and production Cloud Run runner.
 */

import type { IncomingMessage, ServerResponse } from 'http';
import * as crypto from 'crypto';
import {
  processHealthChat,
  streamAvatarChat,
  type ChatRequestPayload,
  type AvatarStreamRequestPayload
} from './geminiBackend';
import { mintRavatarToken, proxyStartLiveSession, mintHeyGenToken } from './ravatarBackend';
import { processPrescriptionOcr, type OcrRequestPayload } from './ocrBackend';
import { synthesizeSpeechBuffer, type TtsStreamRequest } from './ttsBackend';
import {
  mintSessionToken,
  verifySessionToken,
  prewarmUpstreamConnections
} from './authSession';
import { transcribeAudioChunk, type SttTranscribeRequest } from './sttBackend';
import { checkRateLimit } from './rateLimiter';

const ALLOWED_ORIGINS = new Set([
  'http://localhost:8080',
  'http://127.0.0.1:8080',
  'http://localhost:5173',
  'http://127.0.0.1:5173'
]);

function distanceKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const R = 6371;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLon = ((lon2 - lon1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos((lat1 * Math.PI) / 180) *
      Math.cos((lat2 * Math.PI) / 180) *
      Math.sin(dLon / 2) *
      Math.sin(dLon / 2);
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function calculateBoundingBox(lat: number, lng: number, radiusKm: number): {
  nominatimViewbox: string;
  photonBbox: string;
} {
  const latDelta = radiusKm / 111;
  const lngDelta = radiusKm / (111 * Math.cos((lat * Math.PI) / 180));
  const minLng = (lng - lngDelta).toFixed(4);
  const maxLat = (lat + latDelta).toFixed(4);
  const maxLng = (lng + lngDelta).toFixed(4);
  const minLat = (lat - latDelta).toFixed(4);
  return {
    nominatimViewbox: `${minLng},${maxLat},${maxLng},${minLat}`,
    photonBbox: `${minLng},${minLat},${maxLng},${maxLat}`
  };
}

const PHARMACY_NAME_REGEX =
  /pharmacy|pharma|medicos|medico|medical|chemist|druggist|drug\s*store|aushadhi|ausadh|medicine|homoeo|homeo|ayurved|apollo|medplus|wellness\s*forever|netmeds|frank\s*ross|dava/i;

const EXCLUDED_OSM_KEYS = new Set([
  'highway',
  'railway',
  'waterway',
  'aeroway',
  'boundary',
  'place',
  'natural',
  'landuse',
  'leisure',
  'tourism'
]);

const EXCLUDED_OSM_VALUES = new Set([
  'hospital',
  'university',
  'college',
  'school',
  'bus_stop',
  'station',
  'residential',
  'primary',
  'secondary',
  'tertiary'
]);

function isGenuinePharmacyPoi(
  osmKey: string | undefined,
  osmValue: string | undefined,
  name: string,
  photonType?: string
): boolean {
  const k = (osmKey || '').toLowerCase();
  const v = (osmValue || '').toLowerCase();
  const pType = (photonType || '').toLowerCase();
  if (
    EXCLUDED_OSM_KEYS.has(k) ||
    EXCLUDED_OSM_VALUES.has(v) ||
    pType === 'street' ||
    pType === 'district' ||
    pType === 'city' ||
    pType === 'locality'
  ) {
    return false;
  }
  if (
    v === 'pharmacy' ||
    v === 'chemist' ||
    v === 'medical_supply' ||
    v === 'drugstore' ||
    v === 'apotheke'
  ) {
    return true;
  }
  if (/\b(line|lane|road|street|marg|flyover|bridge)\s*$/i.test(name.trim())) {
    return false;
  }
  if ((k === 'amenity' || k === 'shop' || k === 'healthcare' || k === 'office') && PHARMACY_NAME_REGEX.test(name)) {
    return true;
  }
  return false;
}

async function fetchNearbyPharmaciesFromOSM(lat: number, lng: number, radiusKm: number = 8) {
  const { nominatimViewbox, photonBbox } = calculateBoundingBox(lat, lng, radiusKm);
  const pharmacies: any[] = [];
  const seenIds = new Set<string>();

  const pushUniquePharmacy = (candidate: {
    id: string;
    name: string;
    address: string;
    itemLat: number;
    itemLng: number;
    phone?: string;
    openingHours?: string;
    isOpen?: boolean;
    rating?: number;
  }) => {
    if (seenIds.has(candidate.id)) return;
    const dKm = distanceKm(lat, lng, candidate.itemLat, candidate.itemLng);
    if (dKm > radiusKm * 1.5) return;

    // Deduplicate near-identical coordinates (<25m) with same normalized name
    const normName = candidate.name.toLowerCase().replace(/[^a-z0-9]/g, '');
    const duplicate = pharmacies.some((existing) => {
      const existingNorm = existing.name.toLowerCase().replace(/[^a-z0-9]/g, '');
      const nearSameSpot =
        distanceKm(existing.location.lat, existing.location.lng, candidate.itemLat, candidate.itemLng) < 0.025;
      return nearSameSpot && (existingNorm === normName || !normName || !existingNorm);
    });
    if (duplicate) return;

    seenIds.add(candidate.id);
    pharmacies.push({
      id: candidate.id,
      name: candidate.name,
      address: candidate.address,
      distance: dKm < 1 ? `${Math.round(dKm * 1000)} m` : `${dKm.toFixed(1)} km`,
      distanceMeters: Math.round(dKm * 1000),
      phone: candidate.phone,
      rating: candidate.rating,
      isOpen: candidate.isOpen ?? true,
      openingHours: candidate.openingHours || 'Open Today',
      location: { lat: candidate.itemLat, lng: candidate.itemLng }
    });
  };

  // 1. Primary Engine: Komoot Photon OSM Search (supports cloud IPs, proximity bias, and parallel queries)
  const photonQueries = ['pharmacy', 'medicos', 'medical store', 'aushadhi'];
  await Promise.allSettled(
    photonQueries.map(async (q) => {
      try {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 5500);
        const url = `https://photon.komoot.io/api/?q=${encodeURIComponent(q)}&lat=${lat}&lon=${lng}&bbox=${photonBbox}&limit=35`;
        const res = await fetch(url, {
          headers: {
            'User-Agent': 'NirogCare-Platform/1.0 (https://nirog-care-8e4v.vercel.app)',
            Accept: 'application/json'
          },
          signal: controller.signal
        });
        clearTimeout(timer);
        if (!res.ok) return;
        const data = (await res.json()) as { features?: any[] };
        for (const f of data.features || []) {
          const props = f.properties || {};
          const coords = f.geometry?.coordinates;
          if (!Array.isArray(coords) || coords.length < 2) continue;
          const itemLng = Number(coords[0]);
          const itemLat = Number(coords[1]);
          if (isNaN(itemLat) || isNaN(itemLng)) continue;

          const rawName = (props.name || '').trim();
          if (!isGenuinePharmacyPoi(props.osm_key, props.osm_value, rawName || q, props.type)) continue;

          const area = props.street || props.district || props.locality || props.suburb || '';
          let displayName = rawName || 'Medical Store';
          if (/^(pharmacy|chemist|medical store)$/i.test(displayName) && area) {
            displayName = `${displayName} (${area})`;
          }

          const addrParts = [
            props.housenumber && props.street ? `${props.housenumber} ${props.street}` : props.street,
            props.locality || props.suburb || props.district,
            props.city || props.county || props.state
          ].filter(Boolean);

          pushUniquePharmacy({
            id: `osm-${props.osm_type || 'N'}${props.osm_id || `${itemLat}-${itemLng}`}`,
            name: displayName,
            address: addrParts.length > 0 ? addrParts.join(', ') : 'Near your location',
            itemLat,
            itemLng,
            openingHours: props.opening_hours || 'Open Today'
          });
        }
      } catch {
        // Ignore single query failure
      }
    })
  );

  // 2. Secondary Engine: Sequential Nominatim fallback if Photon returned fewer than 5 results
  if (pharmacies.length < 5) {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 5500);
      const nomUrl = `https://nominatim.openstreetmap.org/search?format=jsonv2&amenity=pharmacy&bounded=1&viewbox=${nominatimViewbox}&limit=35`;
      const res = await fetch(nomUrl, {
        headers: {
          'User-Agent': 'NirogCare-Platform/1.0 (https://nirog-care-8e4v.vercel.app)',
          Accept: 'application/json'
        },
        signal: controller.signal
      });
      clearTimeout(timer);
      if (res.ok) {
        const list = (await res.json()) as any[];
        if (Array.isArray(list)) {
          for (const item of list) {
            const itemLat = parseFloat(item.lat);
            const itemLng = parseFloat(item.lon);
            if (isNaN(itemLat) || isNaN(itemLng)) continue;

            const rawParts = (item.display_name || '').split(',').map((s: string) => s.trim());
            const candidateName = (item.name || rawParts[0] || 'Medical Store').trim();
            if (!isGenuinePharmacyPoi(item.category || item.class, item.type, candidateName)) {
              continue;
            }

            let name = candidateName;
            if (/^(pharmacy|chemist)$/i.test(name) && rawParts.length > 1) {
              name = `${rawParts[0]} (${rawParts[1]})`;
            }
            const address = rawParts.slice(1, 4).join(', ') || 'Near your location';
            pushUniquePharmacy({
              id: `osm-${item.osm_id || item.place_id}`,
              name,
              address,
              itemLat,
              itemLng
            });
          }
        }
      }
    } catch {
      // Ignore Nominatim failure
    }
  }

  // 3. Optional Enrichment: Google Places API if configured and billing active
  const googleApiKey = process.env.GOOGLE_MAPS_API_KEY || process.env.VITE_GOOGLE_MAPS_API_KEY;
  if (googleApiKey) {
    try {
      const gUrl = `https://maps.googleapis.com/maps/api/place/nearbysearch/json?location=${lat},${lng}&radius=${radiusKm * 1000}&type=pharmacy&key=${googleApiKey}`;
      const gRes = await fetch(gUrl);
      if (gRes.ok) {
        const gData = (await gRes.json()) as any;
        if (gData.status === 'OK' && Array.isArray(gData.results)) {
          for (const gr of gData.results) {
            const grLat = gr.geometry?.location?.lat;
            const grLng = gr.geometry?.location?.lng;
            if (!grLat || !grLng) continue;
            pushUniquePharmacy({
              id: `gp-${gr.place_id}`,
              name: gr.name,
              address: gr.vicinity || 'Near your location',
              itemLat: grLat,
              itemLng: grLng,
              isOpen: gr.opening_hours ? gr.opening_hours.open_now : true,
              openingHours: gr.opening_hours?.open_now ? 'Open Now' : 'Open Today',
              rating: gr.rating
            });
          }
        }
      }
    } catch {
      // Gracefully fall back to OSM
    }
  }

  pharmacies.sort((a, b) => a.distanceMeters - b.distanceMeters);
  return pharmacies;
}

export async function handleApiRequest(
  req: IncomingMessage,
  res: ServerResponse
): Promise<boolean> {
  const url = (req.url || '').split('?')[0];

  if (!url.startsWith('/api/') || url.startsWith('/api/ws/')) {
    return false;
  }

  const origin = req.headers.origin || '';
  const isVercelOrigin = /^https:\/\/[a-zA-Z0-9_.-]+\.vercel\.app$/.test(origin);
  if (origin && (ALLOWED_ORIGINS.has(origin) || /^http:\/\/(localhost|127\.0\.0\.1):\d+$/.test(origin) || isVercelOrigin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
  } else if (!origin) {
    res.setHeader('Access-Control-Allow-Origin', '*');
  }
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader(
    'Access-Control-Expose-Headers',
    'X-TTS-Provider, X-TTS-Model, X-Voice-Id, X-Pitch-Cents, X-Playback-Rate, X-TTS-Sample-Rate, X-TTS-Request-At, X-TTS-First-Byte-At, X-TTS-Alignment'
  );

  if (req.method === 'OPTIONS') {
    res.statusCode = 204;
    res.end();
    return true;
  }

  res.setHeader('Content-Type', 'application/json');

  try {
    if (url === '/api/location' && (req.method === 'GET' || req.method === 'POST')) {
      const rawLat = (req.headers['x-vercel-ip-latitude'] as string) || '';
      const rawLng = (req.headers['x-vercel-ip-longitude'] as string) || '';
      const city = req.headers['x-vercel-ip-city']
        ? decodeURIComponent(req.headers['x-vercel-ip-city'] as string)
        : null;
      const region = (req.headers['x-vercel-ip-country-region'] as string) || null;
      const country = (req.headers['x-vercel-ip-country'] as string) || 'IN';

      const lat = rawLat ? parseFloat(rawLat) : null;
      const lng = rawLng ? parseFloat(rawLng) : null;

      res.statusCode = 200;
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ lat, lng, city, region, country }));
      return true;
    }

    if (url === '/api/health' && req.method === 'GET') {
      res.statusCode = 200;
      res.end(JSON.stringify({ status: 'ok', time: new Date().toISOString() }));
      return true;
    }

    if (url === '/api/pharmacies' && req.method === 'GET') {
      const parsedUrl = new URL(req.url || '', 'http://localhost');
      const latParam = parsedUrl.searchParams.get('lat');
      const lngParam = parsedUrl.searchParams.get('lng');
      const radiusParam = parsedUrl.searchParams.get('radius');

      let lat = latParam ? parseFloat(latParam) : NaN;
      let lng = lngParam ? parseFloat(lngParam) : NaN;

      if (isNaN(lat) || isNaN(lng)) {
        const rawLat = (req.headers['x-vercel-ip-latitude'] as string) || '';
        const rawLng = (req.headers['x-vercel-ip-longitude'] as string) || '';
        lat = rawLat ? parseFloat(rawLat) : 26.1844;
        lng = rawLng ? parseFloat(rawLng) : 91.7458;
      }

      const radiusKm = radiusParam
        ? Math.min(Math.max(parseFloat(radiusParam) / 1000, 1), 30)
        : 10;

      const pharmacies = await fetchNearbyPharmaciesFromOSM(lat, lng, radiusKm);
      res.statusCode = 200;
      res.setHeader('Content-Type', 'application/json');
      if (pharmacies.length >= 3) {
        res.setHeader('Cache-Control', 's-maxage=300, stale-while-revalidate=600');
      } else {
        res.setHeader('Cache-Control', 'no-store');
      }
      res.end(JSON.stringify({ pharmacies }));
      return true;
    }

    const bodyStr = await readBody(req);
    let bodyJson: Record<string, unknown> = {};
    if (bodyStr) {
      try {
        bodyJson = JSON.parse(bodyStr) as Record<string, unknown>;
      } catch {
        res.statusCode = 400;
        res.end(JSON.stringify({ error: 'INVALID_JSON_BODY' }));
        return true;
      }
    }

    // 1b. Session Token Minting + Upstream Connection Pre-Warming
    if (url === '/api/auth/session' && req.method === 'POST') {
      prewarmUpstreamConnections().catch(() => {
        // Ignore prewarm errors
      });
      const hint = typeof bodyJson.clientHintId === 'string' ? bodyJson.clientHintId : undefined;
      const session = mintSessionToken(hint);
      res.statusCode = 200;
      res.end(JSON.stringify(session));
      return true;
    }

    // Verify Bearer token if provided; NEVER trust client-supplied bodyJson.userId for rate limiting
    const authHeader = req.headers.authorization || '';
    const bearer = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : null;
    const verified = verifySessionToken(bearer);
    const remoteIp = req.socket?.remoteAddress || '127.0.0.1';
    const ipFallbackId =
      'ip_' + crypto.createHash('sha256').update(remoteIp).digest('hex').slice(0, 12);
    const resolvedUserId = verified.valid ? verified.userId : ipFallbackId;

    // 2. Chat with Gemini (Single Brain + Pre-LLM Red Flags + PII Stripping)
    if (url === '/api/chat' && req.method === 'POST') {
      const chatReq: ChatRequestPayload = {
        message: typeof bodyJson.message === 'string' ? bodyJson.message : '',
        language: typeof bodyJson.language === 'string' ? bodyJson.language : undefined,
        userId: resolvedUserId,
        history: Array.isArray(bodyJson.history)
          ? (bodyJson.history as ChatRequestPayload['history'])
          : undefined
      };
      const response = await processHealthChat(chatReq);
      res.statusCode = 200;
      res.end(JSON.stringify(response));
      return true;
    }

    // 2a-stream. Real-Time Talking Avatar Streaming Chat (SSE tokens + punctuation sentence chunks)
    if (url === '/api/chat/stream' && req.method === 'POST') {
      const streamReq: AvatarStreamRequestPayload = {
        message: typeof bodyJson.message === 'string' ? bodyJson.message : '',
        characterId: typeof bodyJson.characterId === 'string' ? bodyJson.characterId : undefined,
        language: typeof bodyJson.language === 'string' ? bodyJson.language : undefined,
        userId: resolvedUserId,
        history: Array.isArray(bodyJson.history)
          ? (bodyJson.history as AvatarStreamRequestPayload['history'])
          : undefined
      };
      await streamAvatarChat(streamReq, res);
      return true;
    }

    // 2a-tts. Real-Time Streaming TTS (Swappable TtsProvider: ElevenLabs PCM24k + Local PCM Fallback)
    if (url === '/api/tts/stream' && req.method === 'POST') {
      const ttsText = typeof bodyJson.text === 'string' ? bodyJson.text : '';
      const rl = checkRateLimit(resolvedUserId, ttsText.length);
      if (!rl.allowed) {
        res.statusCode = 429;
        res.end(JSON.stringify({ error: 'RATE_LIMIT_EXCEEDED', message: rl.reason }));
        return true;
      }
      const ttsReq: TtsStreamRequest = {
        text: ttsText,
        characterId: typeof bodyJson.characterId === 'string' ? bodyJson.characterId : undefined,
        language: typeof bodyJson.language === 'string' ? bodyJson.language : undefined,
        voiceId: typeof bodyJson.voiceId === 'string' ? bodyJson.voiceId : undefined,
        simulateFailure: Boolean(bodyJson.simulateFailure)
      };
      const ttsResult = await synthesizeSpeechBuffer(ttsReq);
      res.statusCode = 200;
      res.setHeader('Content-Type', ttsResult.contentType);
      res.setHeader('Content-Length', String(ttsResult.audioBuffer.byteLength));
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('X-TTS-Provider', ttsResult.provider);
      res.setHeader('X-TTS-Model', ttsResult.model);
      res.setHeader('X-Voice-Id', ttsResult.voiceId);
      res.setHeader('X-Pitch-Cents', String(ttsResult.pitchCents));
      res.setHeader('X-Playback-Rate', String(ttsResult.playbackRate));
      res.setHeader('X-TTS-Sample-Rate', String(ttsResult.sampleRate));
      res.setHeader('X-TTS-Request-At', String(ttsResult.ttsRequestAt));
      res.setHeader('X-TTS-First-Byte-At', String(ttsResult.firstTtsByteAt));
      if (ttsResult.alignment) {
        res.setHeader(
          'X-TTS-Alignment',
          Buffer.from(JSON.stringify(ttsResult.alignment), 'utf-8').toString('base64')
        );
      }
      res.end(ttsResult.audioBuffer);
      return true;
    }

    // 2a-stt. Server-Side Multilingual Speech-to-Text (Assamese, Hindi, Indian English via Scribe)
    if (url === '/api/stt/transcribe' && req.method === 'POST') {
      const rl = checkRateLimit(resolvedUserId, 100);
      if (!rl.allowed) {
        res.statusCode = 429;
        res.end(JSON.stringify({ error: 'RATE_LIMIT_EXCEEDED', message: rl.reason }));
        return true;
      }
      const sttReq: SttTranscribeRequest = {
        audioBase64: typeof bodyJson.audioBase64 === 'string' ? bodyJson.audioBase64 : '',
        mimeType: typeof bodyJson.mimeType === 'string' ? bodyJson.mimeType : undefined,
        language: typeof bodyJson.language === 'string' ? bodyJson.language : undefined
      };
      const sttRes = await transcribeAudioChunk(sttReq);
      res.statusCode = 200;
      res.end(JSON.stringify(sttRes));
      return true;
    }

    // 2b. HeyGen Interactive Avatar Token Minting (Server-side API key)
    if (url === '/api/heygen/token' && req.method === 'POST') {
      const response = await mintHeyGenToken({ pseudonymousId: resolvedUserId });
      res.statusCode = 200;
      res.end(JSON.stringify(response));
      return true;
    }

    // 3. RAVATAR JWT Token Minting
    if (url === '/api/ravatar/token' && req.method === 'POST') {
      const response = await mintRavatarToken({ pseudonymousId: resolvedUserId });
      res.statusCode = response.error ? 400 : 200;
      res.end(JSON.stringify(response));
      return true;
    }

    // 4. RAVATAR Live Mode Session Starter
    if (url === '/api/ravatar/start-live' && req.method === 'POST') {
      const token =
        authHeader.replace(/^Bearer\s+/i, '') ||
        (typeof bodyJson.token === 'string' ? bodyJson.token : '');
      const avatarId = typeof bodyJson.avatarId === 'string' ? bodyJson.avatarId : '';

      if (!token || !avatarId) {
        res.statusCode = 400;
        res.end(JSON.stringify({ error: 'TOKEN_AND_AVATAR_ID_REQUIRED' }));
        return true;
      }

      const response = await proxyStartLiveSession(token, avatarId);
      res.statusCode = response.error ? 400 : 200;
      res.end(JSON.stringify(response));
      return true;
    }

    // 5. Google Cloud Vision Prescription OCR
    if (url === '/api/ocr/prescription' && req.method === 'POST') {
      const rl = checkRateLimit(resolvedUserId, 100);
      if (!rl.allowed) {
        res.statusCode = 429;
        res.end(JSON.stringify({ error: 'RATE_LIMIT_EXCEEDED', message: rl.reason }));
        return true;
      }
      const ocrReq: OcrRequestPayload = {
        imageBase64: typeof bodyJson.imageBase64 === 'string' ? bodyJson.imageBase64 : '',
        language: typeof bodyJson.language === 'string' ? bodyJson.language : undefined,
        userId: resolvedUserId
      };
      const response = await processPrescriptionOcr(ocrReq);
      res.statusCode = response.error ? 400 : 200;
      res.end(JSON.stringify(response));
      return true;
    }

    res.statusCode = 404;
    res.end(JSON.stringify({ error: 'NOT_FOUND', path: url }));
    return true;
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'UNKNOWN_ERROR';
    res.statusCode = 500;
    res.end(JSON.stringify({ error: 'INTERNAL_SERVER_ERROR', message }));
    return true;
  }
}

function readBody(req: IncomingMessage): Promise<string> {
  const vercelBody = (req as any).body;
  if (vercelBody !== undefined && vercelBody !== null) {
    if (typeof vercelBody === 'string') return Promise.resolve(vercelBody);
    return Promise.resolve(JSON.stringify(vercelBody));
  }

  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (chunk: Buffer | string) => {
      data += String(chunk);
      if (data.length > 15 * 1024 * 1024) {
        req.destroy();
        reject(new Error('PAYLOAD_TOO_LARGE'));
      }
    });
    req.on('end', () => resolve(data));
    req.on('error', (err) => reject(err));
  });
}
