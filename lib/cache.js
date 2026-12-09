/**
 * Centralized In-Memory Cache & Bounded LRU Buffer Cache
 * Prevents memory leaks and ensures cache invalidation works reliably across modules.
 */

const MAX_TTL_CACHE_ENTRIES = 300;
const ttlCache = new Map();

/**
 * Retrieve a cached JSON value if it has not expired.
 */
function getCache(key, ttlMs = 30000) {
  const item = ttlCache.get(key);
  if (!item) return null;
  if (Date.now() - item.time < ttlMs) {
    // Refresh insertion order for LRU behavior
    ttlCache.delete(key);
    ttlCache.set(key, item);
    return item.data;
  }
  ttlCache.delete(key);
  return null;
}

/**
 * Store a value in the bounded TTL cache.
 */
function setCache(key, data) {
  if (ttlCache.has(key)) {
    ttlCache.delete(key);
  } else if (ttlCache.size >= MAX_TTL_CACHE_ENTRIES) {
    // Evict oldest entry
    const oldestKey = ttlCache.keys().next().value;
    if (oldestKey !== undefined) ttlCache.delete(oldestKey);
  }
  ttlCache.set(key, { time: Date.now(), data });
}

/**
 * Invalidate cache entries matching a prefix/substring, or clear all when omitted.
 */
function invalidateCache(prefix = '') {
  if (!prefix) {
    ttlCache.clear();
    return;
  }
  for (const key of Array.from(ttlCache.keys())) {
    if (key.startsWith(prefix) || key.includes(prefix) || (prefix === '/api/teaching' && key.startsWith('dept_'))) {
      ttlCache.delete(key);
    }
  }
}

/**
 * Creates a memory-bounded LRU cache specifically for binary Buffers (e.g., generated PDFs)
 * so serverless functions never exceed memory limits.
 */
function createLruBufferCache(maxEntries = 30, maxTotalBytes = 64 * 1024 * 1024) {
  const cache = new Map();
  let totalBytes = 0;

  function evictOldest() {
    const oldestKey = cache.keys().next().value;
    if (oldestKey !== undefined) {
      const oldBuf = cache.get(oldestKey);
      if (oldBuf && oldBuf.length) totalBytes -= oldBuf.length;
      cache.delete(oldestKey);
    }
  }

  return {
    get(key) {
      const buf = cache.get(key);
      if (!buf) return null;
      cache.delete(key);
      cache.set(key, buf);
      return buf;
    },
    set(key, buf) {
      if (!buf) return;
      const len = buf.length || 0;
      if (len > maxTotalBytes) return; // Never store an item larger than total budget

      if (cache.has(key)) {
        const prev = cache.get(key);
        if (prev && prev.length) totalBytes -= prev.length;
        cache.delete(key);
      }

      while (cache.size >= maxEntries || totalBytes + len > maxTotalBytes) {
        if (cache.size === 0) break;
        evictOldest();
      }

      cache.set(key, buf);
      totalBytes += len;
    },
    deleteByPrefix(prefix) {
      for (const k of Array.from(cache.keys())) {
        if (k.startsWith(prefix) || k.includes(prefix)) {
          const buf = cache.get(k);
          if (buf && buf.length) totalBytes -= buf.length;
          cache.delete(k);
        }
      }
    },
    clear() {
      cache.clear();
      totalBytes = 0;
    },
    stats() {
      return { entries: cache.size, totalBytes };
    }
  };
}

module.exports = {
  getCache,
  setCache,
  invalidateCache,
  createLruBufferCache
};
