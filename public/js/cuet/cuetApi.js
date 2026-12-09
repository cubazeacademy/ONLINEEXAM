/**
 * CUET Learning Platform — API Client, Offline Notes Cache (IndexedDB) & Shared UI Helpers
 */
(function (global) {
  const CUET_TOKEN_KEY = 'cuet_token';
  const MAIN_SSO_TOKEN_KEY = 'edupulse_token';

  function getAuthHeaders(extraHeaders) {
    const headers = Object.assign({}, extraHeaders || {});
    const cuetToken = localStorage.getItem(CUET_TOKEN_KEY);
    const ssoToken = localStorage.getItem(MAIN_SSO_TOKEN_KEY);
    if (cuetToken) headers['X-CUET-Authorization'] = 'Bearer ' + cuetToken;
    if (ssoToken) headers['Authorization'] = 'Bearer ' + ssoToken;
    return headers;
  }

  function buildAuthQueryUrl(path) {
    const cuetToken = localStorage.getItem(CUET_TOKEN_KEY);
    const ssoToken = localStorage.getItem(MAIN_SSO_TOKEN_KEY);
    const sep = path.includes('?') ? '&' : '?';
    if (cuetToken) return path + sep + 'cuet_token=' + encodeURIComponent(cuetToken);
    if (ssoToken) return path + sep + 'token=' + encodeURIComponent(ssoToken);
    return path;
  }

  async function request(path, options) {
    const opts = Object.assign({ method: 'GET' }, options || {});
    opts.headers = getAuthHeaders(opts.headers);
    if (opts.body && typeof opts.body === 'object' && !(opts.body instanceof FormData)) {
      opts.headers['Content-Type'] = 'application/json';
      opts.body = JSON.stringify(opts.body);
    }

    const res = await fetch('/api/cuet' + path, opts);
    let data = {};
    const ct = res.headers.get('content-type') || '';
    if (ct.includes('application/json')) {
      data = await res.json().catch(() => ({}));
    } else if (!res.ok) {
      data = { error: await res.text().catch(() => 'Request failed') };
    }
    if (!res.ok) {
      const err = new Error(data.error || 'Request failed (' + res.status + ')');
      err.status = res.status;
      err.data = data;
      throw err;
    }
    return data;
  }

  async function downloadWithAuth(path, fallbackFilename) {
    const res = await fetch('/api/cuet' + path, {
      headers: getAuthHeaders()
    });
    if (!res.ok) {
      let msg = 'Download failed';
      try {
        const j = await res.json();
        msg = j.error || msg;
      } catch (e) {}
      throw new Error(msg);
    }
    const blob = await res.blob();
    let filename = fallbackFilename || 'download';
    const disp = res.headers.get('content-disposition') || '';
    const match = disp.match(/filename="?([^"]+)"?/i);
    if (match && match[1]) filename = match[1];
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
    return blob;
  }

  const CUET_API = {
    request,
    get: (path) => request(path, { method: 'GET' }),
    post: (path, body) => request(path, { method: 'POST', body }),
    put: (path, body) => request(path, { method: 'PUT', body }),
    patch: (path, body) => request(path, { method: 'PATCH', body }),
    del: (path) => request(path, { method: 'DELETE' }),
    downloadWithAuth,
    buildAuthQueryUrl,
    setCuetToken: (t) => (t ? localStorage.setItem(CUET_TOKEN_KEY, t) : localStorage.removeItem(CUET_TOKEN_KEY)),
    getCuetToken: () => localStorage.getItem(CUET_TOKEN_KEY),
    clearCuetToken: () => localStorage.removeItem(CUET_TOKEN_KEY)
  };

  // IndexedDB Cache for Previously Opened Notes & Downloaded PDFs (Offline Reading Only)
  const DB_NAME = 'cuet_offline_notes_v1';
  const STORE_NOTES = 'notes';
  const STORE_PDFS = 'pdfs';

  function openOfflineDb() {
    return new Promise((resolve, reject) => {
      if (!global.indexedDB) return resolve(null);
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = (e) => {
        const db = e.target.result;
        if (!db.objectStoreNames.contains(STORE_NOTES)) {
          db.createObjectStore(STORE_NOTES, { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains(STORE_PDFS)) {
          db.createObjectStore(STORE_PDFS, { keyPath: 'id' });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  const CUET_OFFLINE = {
    async saveNote(note) {
      try {
        const db = await openOfflineDb();
        if (!db || !note || !note.id) return;
        const tx = db.transaction(STORE_NOTES, 'readwrite');
        tx.objectStore(STORE_NOTES).put(Object.assign({}, note, { cachedAt: new Date().toISOString() }));
      } catch (e) {}
    },
    async getNote(id) {
      try {
        const db = await openOfflineDb();
        if (!db) return null;
        return await new Promise((resolve) => {
          const req = db.transaction(STORE_NOTES, 'readonly').objectStore(STORE_NOTES).get(Number(id));
          req.onsuccess = () => resolve(req.result || null);
          req.onerror = () => resolve(null);
        });
      } catch (e) {
        return null;
      }
    },
    async listNotes() {
      try {
        const db = await openOfflineDb();
        if (!db) return [];
        return await new Promise((resolve) => {
          const req = db.transaction(STORE_NOTES, 'readonly').objectStore(STORE_NOTES).getAll();
          req.onsuccess = () => resolve(req.result || []);
          req.onerror = () => resolve([]);
        });
      } catch (e) {
        return [];
      }
    },
    async savePdfBlob(noteId, blob, filename) {
      try {
        const db = await openOfflineDb();
        if (!db || !blob) return;
        const tx = db.transaction(STORE_PDFS, 'readwrite');
        tx.objectStore(STORE_PDFS).put({ id: Number(noteId), blob, filename, cachedAt: new Date().toISOString() });
      } catch (e) {}
    },
    async getPdfBlob(noteId) {
      try {
        const db = await openOfflineDb();
        if (!db) return null;
        return await new Promise((resolve) => {
          const req = db.transaction(STORE_PDFS, 'readonly').objectStore(STORE_PDFS).get(Number(noteId));
          req.onsuccess = () => resolve(req.result || null);
          req.onerror = () => resolve(null);
        });
      } catch (e) {
        return null;
      }
    }
  };

  // Safe UI Utilities
  function esc(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function toast(message, type) {
    const container = document.getElementById('cuet-toast-container');
    if (!container) return;
    const el = document.createElement('div');
    el.className = 'cuet-toast ' + (type || 'info');
    const icon = type === 'success' ? 'fa-circle-check' : type === 'error' ? 'fa-circle-exclamation' : 'fa-circle-info';
    el.innerHTML = `<i class="fa-solid ${icon}"></i><span>${esc(message)}</span>`;
    container.appendChild(el);
    setTimeout(() => {
      el.style.opacity = '0';
      setTimeout(() => el.remove(), 250);
    }, 3600);
  }

  function openModal(title, htmlContent, maxWidthPx) {
    const overlay = document.getElementById('cuet-modal-overlay');
    const box = document.getElementById('cuet-modal-box');
    const titleEl = document.getElementById('cuet-modal-title');
    const bodyEl = document.getElementById('cuet-modal-body');
    if (!overlay || !box || !titleEl || !bodyEl) return;
    box.style.maxWidth = maxWidthPx ? maxWidthPx + 'px' : '680px';
    titleEl.textContent = title;
    bodyEl.innerHTML = htmlContent;
    overlay.classList.remove('hidden');
  }

  function closeModal() {
    const overlay = document.getElementById('cuet-modal-overlay');
    if (overlay) overlay.classList.add('hidden');
  }

  function formatDate(iso) {
    if (!iso) return '—';
    const d = new Date(iso);
    if (isNaN(d.getTime())) return '—';
    return d.toLocaleString(undefined, {
      year: 'numeric',
      month: 'short',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit'
    });
  }

  function fileToBase64(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(new Error('Failed to read file.'));
      reader.readAsDataURL(file);
    });
  }

  global.CUET_API = CUET_API;
  global.CUET_OFFLINE = CUET_OFFLINE;
  global.CUET_UI = {
    esc,
    toast,
    openModal,
    closeModal,
    formatDate,
    fileToBase64
  };
})(window);
