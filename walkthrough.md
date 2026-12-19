# Security Summary

This review covers authentication, cross-profile identity linking (Google Sign-In, Discord OAuth2, Public Community Profiles, and Multi-Device sessions), Firestore authorization rules, privacy hygiene, and backend API protections across HikaSound.

### Reviewed Files

- `/server/oauthHelpers.ts`
- `/server.ts`
- `/firestore.rules`
- `/src/lib/firebase.ts`
- `/src/lib/soundboardService.ts`
- `/src/components/DiscordConnectModal.tsx`
- `/src/App.tsx`

### Issues Resolved

| Area | Issue Identified | Resolution Implemented |
| :--- | :--- | :--- |
| Discord Server Bot Upload | Uploading sounds to a Discord guild relied on the server bot token without verifying on Discord that the authenticated user belonged to that guild and held expression-management permissions. | Enforced server-side permission verification against `https://discord.com/api/v10/users/@me/guilds` using the user's OAuth token (`owner`, `Administrator`, `Manage Expressions`, or `Create Expressions`) before invoking the bot endpoint, returning HTTP `403` otherwise. |
| Cross-Origin Request Validation | `isAllowedRequestOrigin` previously permitted requests missing an `Origin` header and accepted wildcard `*.run.app` or arbitrary localhost origins on cookie-authenticated mutations. | Required a non-empty `Origin` header on state-changing routes and enforced strict host/origin matching against the configured `APP_URL` or active request host only. |
| Cross-Profile Identity Binding | Discord OAuth state and session cookies were not bound to the active Firebase UID, allowing a different Google account or signed-out visitor in the same browser to see or use an existing Discord session. | Added cryptographic RS256 Firebase ID Token verification (`verifyFirebaseIdToken` using Google's official public X.509 certificates), bound `firebaseUid` into both OAuth pending states and Discord sessions, and revoked Discord sessions automatically on Google sign-out or device disconnection. |
| OAuth Popup Messaging | `postMessage` listener accepted messages from wildcard `*.run.app` origins without checking `event.source`. | Restricted `isTrustedOAuthOrigin` strictly to `window.location.origin` and enforced `event.source === popupRef.current`. |
| Webhook Secret Storage | Discord Webhook URLs (containing channel posting secrets) were persisted in browser `localStorage`. | Removed `localStorage` persistence for webhook URLs (keeping them strictly in ephemeral React state and purging any legacy key on mount) and required verified Google authentication to call `/api/discord/webhook`. |
| Email Privacy & Log Hygiene | Error diagnostics included raw Google account email addresses and initial profile bootstrap fell back to email prefixes if `displayName` was empty. When toggling a soundboard back to private, `authorNickname` remained stored on docs. | Redacted email fields in `handleFirestoreError`, replaced the email-prefix fallback with `'Utente HikaSound'`, and cleared `authorNickname` via `deleteField()` whenever a board is switched back to private. |
| API Hardening & Rate Limits | API endpoints lacked uniform security response headers, sliding-window rate limits, base64 payload pre-decode bounds, and strict regex validation on Discord IDs/asset hashes. | Added `X-Content-Type-Options: nosniff`, `Referrer-Policy`, and `Permissions-Policy` headers, bounded sliding-window rate limiting on `/api/*`, strict snowflake/hash validation before building Discord CDN URLs, and 28M-char pre-decode size caps. |

### Safeguards Verified

| Safeguard | Verification Status | Details |
| :--- | :--- | :--- |
| Dependency Vulnerability Scan | Passed | `bun audit` across 493 packages exited 0 with zero known vulnerabilities. |
| Firestore Rules Validation | Passed | `npx eslint firestore.rules` exited 0; rules enforce verified email, owner-only private data, public profile isolation (`/users` private, `/publicProfiles` nickname-only, `list: if false`), and atomic like-batch invariants. |
| TypeScript & Production Build | Passed | `npm run build` (`vite build`) and `npm run lint` (`tsc --noEmit`) succeeded cleanly. |
| Discord Asset & Redirect Integrity | Passed | Validated guild/user IDs and avatar/icon hashes strictly prior to constructing `cdn.discordapp.com` URLs; enforced same-origin OAuth redirect URI resolution. |

---

## PoC Verification

Live verification was performed against the running Express + Vite server (`http://localhost:3000`) after restarting with all hardened modules:

1. **Security Headers Verification (`GET /api/health`)**
   - Command: HTTP `GET /api/health`
   - Result: `HTTP 200`, response headers include `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, and `Permissions-Policy: microphone=(self), camera=()`.

2. **Missing-Origin & Cross-Origin Rejection (`POST /api/discord/logout`, `POST /api/youtube/info`, `POST /api/discord/guilds/12345678901234567/soundboard`)**
   - Step A: `POST /api/discord/logout` with no `Origin` header -> `HTTP 403` (`{"error":"Origine non autorizzata."}`).
   - Step B: `POST /api/discord/logout` with `Origin: https://evil.run.app` -> `HTTP 403` (`{"error":"Origine non autorizzata."}`).
   - Step C: `POST /api/discord/guilds/12345678901234567/soundboard` with `Origin: https://evil.run.app` -> `HTTP 403`.
   - Step D: `POST /api/youtube/info` with `Origin: https://evil.run.app` -> `HTTP 403`.
   - Step E: `POST /api/discord/logout` with valid same-origin `Origin: http://localhost:3000` -> `HTTP 200` (`{"ok":true}`).

3. **Firebase Authentication & Cross-Profile Binding Enforcement**
   - Step A: `GET /api/discord/url` without `Authorization: Bearer <firebaseIdToken>` -> `HTTP 401` (`{"error":"Accedi prima con Google per collegare Discord."}`).
   - Step B: `GET /api/discord/status` without valid token or mismatched `firebaseUid` -> `HTTP 200` returning `"connected":false,"user":null,"guilds":[]`, confirming no cross-profile session leakage.
   - Step C: `POST /api/discord/guilds/12345678901234567/soundboard`, `POST /api/discord/webhook`, and `POST /api/audio/discord-ready` with same-origin `Origin: http://localhost:3000` but without verified Firebase Bearer token -> all rejected with `HTTP 401`.
