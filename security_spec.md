# Security Specification — HikaSound

## 1. Data Invariants
1. **User Profile PII Isolation**: `users/{userId}` holds private account metadata and can only be read/written by `request.auth.uid == userId`. Public creator identity lives strictly in `publicProfiles/{userId}`, which stores only `uid`, `nickname` (2–32 safe chars), optional `bio` (<= 140 chars), and timestamps — never email or Google display name.
2. **Board Ownership & Publishing Gate**: A `boards/{boardId}` document must have `ownerId == request.auth.uid`. It can be read/listed by other signed-in users only when `isPublic == true`. Publishing (`isPublic == true`) requires `authorNickname` (2–32 chars) and an existing `publicProfiles/{request.auth.uid}` document.
3. **Pad Relational Integrity & Public Telemetry**: A `pads/{padId}` document requires its parent `boardId` and `audioBlobId` to be owned by `request.auth.uid`. Signed-in users can read/list public pads (`isPublic == true`) and verified users may increment `playCount` by `+1` and set `lastPlayedAt == request.time` on public pads without modifying any other fields.
4. **AudioBlob Immutability & Size Guard**: An `audioBlobs/{blobId}` document must be owned by `request.auth.uid`, contain valid `audioBytes` (`1 <= size <= 750000`), and never allows mutating audio binary data or metadata after creation (only owner toggling `isPublic` boolean).
5. **Atomic Board Likes**: Creating/deleting `boardLikes/{boardId}_{uid}` is allowed only for verified users on public boards and must atomically increment/decrement `likesCount` on `boards/{boardId}` in the same batch (`getAfter` check).
6. **Timestamp Integrity**: `createdAt` on create and `updatedAt` on create/update must equal `request.time`.
7. **Pad Media & Emoji Constraints**: Optional `emoji` (`<= 16` chars) and `imageDataUrl` (`<= 65000` chars matching `^data:image/(webp|jpeg|png|gif);base64,[A-Za-z0-9+/=]+$`) prevent oversized documents and scriptable URI injection (`javascript:`, `text/html`, SVG `<script>`).

## 2. Dirty Dozen Attack Payloads
1. Unauthenticated read/write to `publicProfiles`, `boards`, `pads`, `audioBlobs`, `boardLikes`, or `users`.
2. Unverified email user attempting to publish a board, like a board, or increment play count.
3. Publishing a board (`isPublic: true`) without first creating a `publicProfiles/{uid}` nickname document.
4. Storing or injecting PII (`email`) or ghost fields into `publicProfiles/{userId}` or `boards/{boardId}`.
5. Spoofing `ownerId` or `authorNickname` on another user's public board or pad.
6. Incrementing `playCount` by `+500` or modifying `label`/`audioBlobId` on another user's public pad.
7. Creating a `boardLikes` record without atomically updating `boards/{boardId}.likesCount` by `+1`, or liking the same board twice under a forged `likeId`.
8. Altering `audioBytes` or `byteSize` inside `audioBlobs/{blobId}` during a visibility update.
9. Injecting oversized strings (> 1KB) into `{boardId}`, `{padId}`, `{likeId}`, or `nickname`, or injecting an oversized/non-raster `imageDataUrl` (`data:image/svg+xml`, `javascript:...`, or > 65KB).
10. Querying `list` on `boards` or `pads` for private records belonging to another user.
11. Reading `users/{otherUid}` to scrape emails/names.
12. Forging client `createdAt`, `updatedAt`, or `lastPlayedAt` timestamps not equal to `request.time`.
