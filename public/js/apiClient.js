/**
 * Shared Frontend API, Auth Token & UI Utility Module
 * Loaded before app.js, scheduleApp.js, and judgeApp.js to keep all 4 systems cleanly decoupled.
 */
(function () {
  const isFileProto = typeof window !== 'undefined' && window.location.protocol === 'file:';
  const isLocalhost = typeof window !== 'undefined' && ['localhost', '127.0.0.1'].includes(window.location.hostname);
  const API_BASE = (isFileProto || (isLocalhost && window.location.port && window.location.port !== '3000'))
    ? 'http://localhost:3000'
    : '';

  window.API_BASE = API_BASE;
  window.apiUrl = function (path) {
    return API_BASE + path;
  };

  window.escapeHtml = function (str) {
    if (str === null || str === undefined) return '';
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#039;');
  };

  window.getAuthToken = function () {
    return localStorage.getItem('edupulse_token') || '';
  };

  // Enhance window.fetch so every same-origin /api/* call automatically carries Bearer token
  // and handles 401 session expiry consistently across all 4 systems.
  const nativeFetch = window.fetch.bind(window);
  let handlingAuthExpiry = false;

  window.fetch = async function (input, init = {}) {
    const urlStr = typeof input === 'string' ? input : (input && input.url ? input.url : '');
    const isApiRequest = urlStr.startsWith('/api/') || urlStr.includes('/api/');
    const isLoginRequest = urlStr.includes('/api/auth/login') || urlStr.includes('/api/auth/session');

    let nextInit = init;
    if (isApiRequest) {
      const token = window.getAuthToken();
      if (token) {
        const headers = new Headers(init.headers || (typeof input !== 'string' && input.headers) || {});
        if (!headers.has('Authorization')) {
          headers.set('Authorization', `Bearer ${token}`);
        }
        nextInit = { ...init, headers };
      }
    }

    const response = await nativeFetch(input, nextInit);

    if (isApiRequest && !isLoginRequest && response.status === 401 && !handlingAuthExpiry) {
      handlingAuthExpiry = true;
      try {
        localStorage.removeItem('edupulse_token');
        if (typeof window.logout === 'function') {
          window.logout(true);
        }
      } finally {
        setTimeout(() => { handlingAuthExpiry = false; }, 1000);
      }
    }

    return response;
  };
})();
