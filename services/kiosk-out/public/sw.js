/**
 * Smart Gate Kiosk — Service Worker v2
 * ======================================
 * Provides full offline support for the tablet PWA.
 *
 * 🛡️ v2 Features:
 *   - Caches app shell (/, manifest, icons)
 *   - Caches ONNX AI models for offline face recognition
 *   - Caches MediaPipe WASM binaries
 *   - Caches CDN assets (jsDelivr, Hugging Face, Google Storage)
 *   - Network-first strategy for fresh data, cache fallback offline
 *   - Auto-versioning: new cache per install, old caches deleted
 */

const CACHE_PREFIX = "smart-gate-kiosk";
const CACHE_VERSION = "v6";
const APP_CACHE = `${CACHE_PREFIX}-${CACHE_VERSION}-app`;
const ASSET_CACHE = `${CACHE_PREFIX}-${CACHE_VERSION}-assets`;
const MODEL_CACHE = `${CACHE_PREFIX}-${CACHE_VERSION}-models`;
const CACHE_NAMES = [APP_CACHE, ASSET_CACHE, MODEL_CACHE];

// Cache the app shell during the first online install so the kiosk boots
// offline. Face models are cached on first access (see MODEL_URLS).
const STATIC_ASSETS = [
  "/",
  "/manifest.json",
  "/icon-192.png",
  "/icon-512.png",
  "/icon-192.svg",
  "/icon-512.svg",
];

// 🛡️ AI model URLs to cache for offline face recognition + detection
// These are fetched in the `fetch` handler and cached on first access
const MODEL_URLS = [
  // Local ONNX under /models/ — the uniform CLIP encoder is ~89 MB. Without
  // this rule it fell through to the network-first branch and the browser
  // re-downloaded all 89 MB on every reload. Cache-first here; bump
  // CACHE_VERSION whenever a model file changes.
  "/models/",
  // ArcFace ONNX model (Hugging Face - WePrompt/buffalo_sc)
  // NOTE: /models/ is cache-first with no expiry, so anything under it is
  // frozen on the tablet until CACHE_VERSION changes. uniform_prompts.json is
  // handled below as the one exception: it is the *decision rule*, not a
  // weight blob, and a tablet running month-old prompts silently judges a
  // different uniform than the one the code describes.
  "huggingface.co/WePrompt/buffalo_sc",
  // MediaPipe face detector (Google Storage)
  "storage.googleapis.com/mediapipe-models",
  // ONNX Runtime Web WASM + JS
  "cdn.jsdelivr.net/npm/onnxruntime-web@1.27.0",
  // MediaPipe Tasks Vision WASM
  "cdn.jsdelivr.net/npm/@mediapipe/tasks-vision",
];

// ─── Install ────────────────────────────────────────────────

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(APP_CACHE).then((cache) => {
      return cache.addAll(STATIC_ASSETS);
    }),
  );

  // Store the cache name for the activate handler
  self.skipWaiting();
});

// ─── Activate ───────────────────────────────────────────────

/**
 * Which of the current caches an older cache's entries belong in.
 * Cache names end in -app, -assets or -models.
 */
function bucketFor(name) {
  if (name.endsWith("-app")) return APP_CACHE;
  if (name.endsWith("-models")) return MODEL_CACHE;
  return ASSET_CACHE;
}

/**
 * Move everything cached under an older CACHE_VERSION into the matching new
 * cache before the old one is deleted.
 *
 * A version bump used to be destructive, and that is not visible until the
 * gate is offline: the 6 MB ArcFace model, the MediaPipe detector and its
 * WASM, the 89 MB CLIP encoder and every student photo cached from Supabase
 * all vanished, so face recognition could not start at a gate with no network
 * at that moment. Carrying the entries over makes a bump cost nothing.
 */
async function carryForward(staleNames) {
  const targets = {
    [APP_CACHE]: await caches.open(APP_CACHE),
    [ASSET_CACHE]: await caches.open(ASSET_CACHE),
    [MODEL_CACHE]: await caches.open(MODEL_CACHE),
  };

  for (const name of staleNames) {
    const older = await caches.open(name);
    const target = targets[bucketFor(name)];
    if (!target) continue;
    for (const request of await older.keys()) {
      try {
        if (await target.match(request)) continue;
        const response = await older.match(request);
        if (response) await target.put(request, response);
      } catch {
        // An entry that cannot be copied is just a re-download later.
      }
    }
    await caches.delete(name);
  }
}

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then(async (cacheNames) => {
        const stale = cacheNames.filter(
          (name) => name.startsWith(CACHE_PREFIX) && !CACHE_NAMES.includes(name),
        );
        if (stale.length > 0) await carryForward(stale);
        await self.clients.claim();
      })
      .catch((err) => console.warn("[SW] activate migration failed:", err)),
  );
});

// ─── Fetch ──────────────────────────────────────────────────

self.addEventListener("fetch", (event) => {
  // Only handle GET requests
  if (event.request.method !== "GET") return;

  const url = event.request.url;

  // Prompt embeddings change whenever the uniform rule changes, so they get
  // network-first with the cache only as the offline fallback. The fetch site
  // also passes ?v= so a new rule set can never resolve to a stale cache entry.
  if (url.includes("/models/uniform_prompts.json")) {
    event.respondWith(
      fetch(event.request)
        .then((response) => {
          if (response.status === 200) {
            const clone = response.clone();
            caches.open(MODEL_CACHE).then((cache) => cache.put(event.request, clone));
          }
          return response;
        })
        .catch(() =>
          caches.match(event.request).then((cached) => cached ?? new Response("", { status: 504 })),
        ),
    );
    return;
  }

  // 🛡️ Cache AI model files aggressively (cache-first for CDN assets)
  // This enables fully offline face recognition after initial load
  if (MODEL_URLS.some((modelUrl) => url.includes(modelUrl))) {
    event.respondWith(
      caches.match(event.request).then((cached) => {
        if (cached) return cached;
        return fetch(event.request).then((response) => {
          if (response.status === 200) {
            const clone = response.clone();
            caches.open(MODEL_CACHE).then((cache) => {
              cache.put(event.request, clone);
            });
          }
          return response;
        });
      }),
    );
    return;
  }

  // Navigation requests: network-first, fall back to cached app shell
  if (event.request.mode === "navigate") {
    event.respondWith(
      fetch(event.request).catch(async () => {
        const cacheNames = await caches.keys();
        for (const name of cacheNames) {
          if (CACHE_NAMES.includes(name)) {
            const cache = await caches.open(name);
            const match = await cache.match("/");
            if (match) return match;
          }
        }
        return new Response("Offline", { status: 503 });
      }),
    );
    return;
  }

  // All other GET requests: network-first, cache fallback
  event.respondWith(
    fetch(event.request)
      .then((response) => {
        if (response.status === 200) {
          // 🛡️ Cache CDN assets for offline use
          // supabase.co = student photos (embedding generation needs them offline)
          if (
            url.startsWith(self.location.origin) ||
            url.includes("storage.googleapis.com") ||
            url.includes("cdn.jsdelivr.net") ||
            url.includes("huggingface.co") ||
            url.includes("supabase.co")
          ) {
            const clone = response.clone();
            caches.open(ASSET_CACHE).then((cache) => {
              cache.put(event.request, clone);
            });
          }
        }
        return response;
      })
      .catch(async () => {
        const cacheNames = await caches.keys();
        for (const name of cacheNames) {
          if (CACHE_NAMES.includes(name)) {
            const cache = await caches.open(name);
            const match = await cache.match(event.request);
            if (match) return match;
          }
        }
        return new Response("Not found", { status: 404 });
      }),
  );
});
