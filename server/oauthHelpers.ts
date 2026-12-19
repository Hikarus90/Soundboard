import crypto from 'crypto';

export interface DiscordSession {
  firebaseUid: string;
  userId: string;
  accessToken: string;
  expiresAt: number;
}

interface PendingStateEntry {
  firebaseUid: string;
  nonceHash: string;
  createdAt: number;
}

export interface VerifiedFirebaseUser {
  uid: string;
  emailVerified: boolean;
}

interface CertCache {
  certs: Record<string, string>;
  expiresAt: number;
}

const STATE_TTL_MS = 10 * 60 * 1000;
const SESSION_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_ENTRIES = 2000;
const GOOGLE_CERTS_URL =
  'https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com';

export const STATE_COOKIE_NAME = 'hikasound_oauth_nonce';
export const SESSION_COOKIE_NAME = 'hikasound_discord_session';

export const DISCORD_SNOWFLAKE_REGEX = /^\d{15,25}$/;
export const DISCORD_ASSET_HASH_REGEX = /^[a-zA-Z0-9_-]{1,64}$/;

export const OAUTH_COOKIE_BASE = {
  httpOnly: true,
  secure: true,
  sameSite: 'none' as const,
};

const g = globalThis as unknown as {
  __hikaPendingStates?: Map<string, PendingStateEntry>;
  __hikaDiscordSessions?: Map<string, DiscordSession>;
  __hikaFirebaseCertCache?: CertCache;
};

const pendingStates = (g.__hikaPendingStates ??= new Map<string, PendingStateEntry>());
const discordSessions = (g.__hikaDiscordSessions ??= new Map<string, DiscordSession>());

export function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value).digest('hex');
}

export function timingSafeEqualHex(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function pruneMap<T extends { createdAt?: number; expiresAt?: number }>(
  map: Map<string, T>,
  ttlMs?: number,
) {
  const now = Date.now();
  for (const [k, v] of map.entries()) {
    if (
      (typeof v.expiresAt === 'number' && v.expiresAt <= now) ||
      (typeof v.createdAt === 'number' && typeof ttlMs === 'number' && v.createdAt + ttlMs <= now)
    ) {
      map.delete(k);
    }
  }
  while (map.size > MAX_ENTRIES) {
    const oldest = map.keys().next().value;
    if (!oldest) break;
    map.delete(oldest);
  }
}

export function issueOAuthState(firebaseUid: string): { state: string; nonce: string } {
  pruneMap(pendingStates, STATE_TTL_MS);
  const state = crypto.randomBytes(24).toString('hex');
  const nonce = crypto.randomBytes(24).toString('hex');
  pendingStates.set(state, {
    firebaseUid,
    nonceHash: sha256Hex(nonce),
    createdAt: Date.now(),
  });
  return { state, nonce };
}

export function verifyAndConsumeOAuthState(
  state: string,
  nonceCookie: string | undefined,
): { valid: true; firebaseUid: string } | { valid: false } {
  pruneMap(pendingStates, STATE_TTL_MS);
  if (!state || !nonceCookie) return { valid: false };
  const entry = pendingStates.get(state);
  pendingStates.delete(state);
  if (!entry) return { valid: false };
  if (Date.now() - entry.createdAt > STATE_TTL_MS) return { valid: false };
  if (!timingSafeEqualHex(entry.nonceHash, sha256Hex(nonceCookie))) {
    return { valid: false };
  }
  return { valid: true, firebaseUid: entry.firebaseUid };
}

export function createDiscordSession(
  firebaseUid: string,
  userId: string,
  accessToken: string,
  expiresInSec?: number,
): string {
  pruneMap(discordSessions);
  const sessionId = crypto.randomBytes(32).toString('hex');
  const ttlMs =
    typeof expiresInSec === 'number' && expiresInSec > 60
      ? Math.min(SESSION_TTL_MS, expiresInSec * 1000)
      : SESSION_TTL_MS;
  discordSessions.set(sessionId, {
    firebaseUid,
    userId,
    accessToken,
    expiresAt: Date.now() + ttlMs,
  });
  return sessionId;
}

export function getDiscordSession(sessionId: string | undefined): DiscordSession | null {
  if (!sessionId) return null;
  pruneMap(discordSessions);
  const session = discordSessions.get(sessionId);
  if (!session) return null;
  if (session.expiresAt <= Date.now()) {
    discordSessions.delete(sessionId);
    return null;
  }
  return session;
}

export function deleteDiscordSession(sessionId: string | undefined) {
  if (!sessionId) return;
  discordSessions.delete(sessionId);
}

export function getAppUrl(req?: {
  headers?: Record<string, string | string[] | undefined>;
  protocol?: string;
}): string {
  const configured = (process.env.APP_URL || '').trim().replace(/\/+$/, '');
  if (configured) return configured;

  const hostHeader = req?.headers?.['x-forwarded-host'] || req?.headers?.host;
  const host = Array.isArray(hostHeader) ? hostHeader[0] : hostHeader;
  const protoHeader = req?.headers?.['x-forwarded-proto'];
  const proto = Array.isArray(protoHeader) ? protoHeader[0] : protoHeader || req?.protocol || 'https';
  if (host) {
    return `${proto}://${host}`.replace(/\/+$/, '');
  }
  return 'http://localhost:3000';
}

export function getRedirectUri(
  callbackPath = '/auth/callback',
  req?: { headers?: Record<string, string | string[] | undefined>; protocol?: string },
): string {
  const base = getAppUrl(req);
  const normalizedPath = callbackPath.startsWith('/') ? callbackPath : `/${callbackPath}`;
  return `${base}${normalizedPath}`;
}

export function isAllowedRequestOrigin(
  originHeader: string | string[] | undefined,
  req?: { headers?: Record<string, string | string[] | undefined>; protocol?: string },
): boolean {
  const raw = Array.isArray(originHeader) ? originHeader[0] : originHeader;
  if (!raw || typeof raw !== 'string') return false;

  try {
    const originUrl = new URL(raw);
    const appOrigin = new URL(getAppUrl(req)).origin;
    if (originUrl.origin === appOrigin) return true;

    const configured = (process.env.APP_URL || '').trim().replace(/\/+$/, '');
    if (configured) {
      try {
        if (originUrl.origin === new URL(configured).origin) return true;
      } catch {
        // ignore invalid APP_URL
      }
    }

    // Also compare directly against the incoming request host (supports Shared/Dev preview domains)
    const hostHeader = req?.headers?.['x-forwarded-host'] || req?.headers?.host;
    const rawHost = Array.isArray(hostHeader) ? hostHeader[0] : hostHeader;
    if (rawHost) {
      const host = rawHost.split(',')[0].trim().toLowerCase();
      if (originUrl.host.toLowerCase() === host && (originUrl.protocol === 'https:' || originUrl.protocol === 'http:')) {
        return true;
      }
    }

    return false;
  } catch {
    return false;
  }
}

async function fetchGooglePublicCerts(forceRefresh = false): Promise<Record<string, string>> {
  const now = Date.now();
  const cached = g.__hikaFirebaseCertCache;
  if (!forceRefresh && cached && cached.expiresAt > now) {
    return cached.certs;
  }

  const res = await fetch(GOOGLE_CERTS_URL, { signal: AbortSignal.timeout(8_000) });
  if (!res.ok) {
    throw new Error(`Impossibile scaricare i certificati Firebase (${res.status}).`);
  }
  const certs = (await res.json()) as Record<string, string>;
  const cacheControl = res.headers.get('cache-control') || '';
  const maxAgeMatch = cacheControl.match(/max-age=(\d+)/i);
  const maxAgeSec = maxAgeMatch ? Math.max(60, Math.min(86_400, Number(maxAgeMatch[1]))) : 3600;
  g.__hikaFirebaseCertCache = {
    certs,
    expiresAt: now + maxAgeSec * 1000,
  };
  return certs;
}

function decodeJwtPart<T>(part: string): T | null {
  try {
    const json = Buffer.from(part, 'base64url').toString('utf8');
    return JSON.parse(json) as T;
  } catch {
    return null;
  }
}

export async function verifyFirebaseIdToken(
  authHeader: string | string[] | undefined,
  expectedProjectId: string,
): Promise<VerifiedFirebaseUser | null> {
  const rawHeader = Array.isArray(authHeader) ? authHeader[0] : authHeader;
  if (!rawHeader || typeof rawHeader !== 'string' || !rawHeader.startsWith('Bearer ')) {
    return null;
  }
  const token = rawHeader.slice(7).trim();
  if (!token || token.length > 8192) return null;

  const segments = token.split('.');
  if (segments.length !== 3) return null;
  const [headerB64, payloadB64, signatureB64] = segments;

  const header = decodeJwtPart<{ alg?: string; kid?: string }>(headerB64);
  const payload = decodeJwtPart<{
    aud?: string;
    iss?: string;
    sub?: string;
    exp?: number;
    iat?: number;
    auth_time?: number;
    email_verified?: boolean;
  }>(payloadB64);

  if (!header || !payload || header.alg !== 'RS256' || typeof header.kid !== 'string' || !header.kid) {
    return null;
  }

  let certs = await fetchGooglePublicCerts(false);
  let pem = certs[header.kid];
  if (!pem) {
    certs = await fetchGooglePublicCerts(true);
    pem = certs[header.kid];
  }
  if (!pem) return null;

  try {
    const verifier = crypto.createVerify('RSA-SHA256');
    verifier.update(`${headerB64}.${payloadB64}`);
    verifier.end();
    const signatureBuf = Buffer.from(signatureB64, 'base64url');
    if (!verifier.verify(pem, signatureBuf)) {
      return null;
    }
  } catch {
    return null;
  }

  const nowSec = Math.floor(Date.now() / 1000);
  const expectedIssuer = `https://securetoken.google.com/${expectedProjectId}`;
  if (
    payload.aud !== expectedProjectId ||
    payload.iss !== expectedIssuer ||
    typeof payload.sub !== 'string' ||
    !/^[a-zA-Z0-9_-]{1,128}$/.test(payload.sub) ||
    typeof payload.exp !== 'number' ||
    payload.exp <= nowSec ||
    typeof payload.iat !== 'number' ||
    payload.iat > nowSec + 300 ||
    (typeof payload.auth_time === 'number' && payload.auth_time > nowSec + 300) ||
    payload.email_verified !== true
  ) {
    return null;
  }

  return {
    uid: payload.sub,
    emailVerified: true,
  };
}

export function escapeHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function renderOAuthCallbackHtml(success: boolean, errorMessage?: string): string {
  const safeMsg = escapeHtml(
    errorMessage || (success ? 'Account Discord collegato!' : 'Autenticazione Discord non completata.'),
  );
  const payload = JSON.stringify(
    success ? { type: 'OAUTH_AUTH_SUCCESS' } : { type: 'OAUTH_AUTH_ERROR', error: safeMsg },
  );

  return `<!DOCTYPE html>
<html lang="it">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>HikaSound — Discord OAuth</title>
  <style>
    body { margin: 0; font-family: system-ui, -apple-system, sans-serif; background: #090A0D; color: #F4F4F5; display: flex; min-height: 100vh; align-items: center; justify-content: center; text-align: center; padding: 24px; }
    .card { max-width: 360px; background: #13151B; border: 1px solid #262934; border-radius: 16px; padding: 24px; }
    h1 { font-size: 18px; margin: 0 0 8px; }
    p { font-size: 13px; color: #A1A1AA; margin: 0 0 16px; }
    button { background: #FF6B2C; color: #090A0D; border: 0; border-radius: 10px; padding: 10px 16px; font-weight: 700; font-size: 13px; cursor: pointer; }
  </style>
</head>
<body>
  <div class="card">
    <h1>${success ? 'Discord collegato' : 'Errore connessione Discord'}</h1>
    <p>${safeMsg}</p>
    <button onclick="window.close()">Chiudi finestra</button>
  </div>
  <script>
    (function() {
      try {
        if (window.opener && !window.opener.closed) {
          window.opener.postMessage(${payload}, window.location.origin);
        }
      } catch (e) {}
      setTimeout(function() { window.close(); }, 350);
    })();
  </script>
</body>
</html>`;
}
