/**
 * CUET Learning Platform — Application Bootstrap, Auth, Navigation,
 * Global Search, Notifications Bell & Theme Controller
 */
(function (global) {
  const { esc, toast, closeModal, formatDate } = global.CUET_UI;

  let currentUser = null;
  let currentRoute = '';
  let currentParams = {};
  let navSeq = 0;
  let searchTimer = null;

  const ADMIN_NAV = [
    { id: 'overview', label: 'Overview', icon: 'fa-compass' },
    { id: 'dashboard', label: 'Dashboard', icon: 'fa-gauge-high' },
    { id: 'students', label: 'Students', icon: 'fa-users' },
    { id: 'admin-users', label: 'Admin Users', icon: 'fa-user-shield', mainAdminOnly: true },
    { id: 'subjects', label: 'Subjects & Units', icon: 'fa-sitemap' },
    { id: 'mcqs', label: 'MCQ Management', icon: 'fa-list-check' },
    { id: 'excel-upload', label: 'Excel Upload', icon: 'fa-file-excel' },
    { id: 'notes', label: 'Notes Management', icon: 'fa-book-open' },
    { id: 'mock-tests', label: 'Mock Tests', icon: 'fa-clipboard-check' },
    { id: 'performance', label: 'Student Performance', icon: 'fa-chart-line' },
    { id: 'reports', label: 'Reports', icon: 'fa-file-export' },
    { id: 'logs', label: 'Activity Logs', icon: 'fa-clock-rotate-left' }
  ];

  const STUDENT_NAV = [
    { id: 'dashboard', label: 'Dashboard', icon: 'fa-house' },
    { id: 'mcq-practice', label: 'MCQ Practice', icon: 'fa-list-check' },
    { id: 'unit-analytics', label: 'Unit & Subject Analytics', icon: 'fa-chart-bar' },
    { id: 'notes', label: 'Study Notes', icon: 'fa-book-open' },
    { id: 'mock-tests', label: 'Mock Tests', icon: 'fa-stopwatch' },
    { id: 'progress-report', label: 'My Progress Report', icon: 'fa-chart-pie' },
    { id: 'profile', label: 'Profile & Password', icon: 'fa-user-gear' }
  ];

  const STUDENT_ALLOWED_ROUTES = new Set([
    'dashboard',
    'student-dashboard',
    'mcq-practice',
    'unit-analytics',
    'subject',
    'practice',
    'notes',
    'mock-tests',
    'progress-report',
    'profile'
  ]);

  let sidebarSubjectsData = [];

  function applyTheme(theme) {
    const clean = theme === 'dark' ? 'dark' : 'light';
    document.documentElement.setAttribute('data-theme', clean);
    localStorage.setItem('cuet_theme', clean);
    const iconCls = clean === 'dark' ? 'fa-solid fa-sun' : 'fa-solid fa-moon';
    const b1 = document.getElementById('cuet-theme-toggle');
    const b2 = document.getElementById('login-theme-toggle');
    if (b1) b1.innerHTML = `<i class="${iconCls}"></i>`;
    if (b2) b2.innerHTML = `<i class="${iconCls}"></i>`;
  }

  function toggleTheme() {
    const cur = document.documentElement.getAttribute('data-theme') || 'light';
    applyTheme(cur === 'dark' ? 'light' : 'dark');
  }

  function syncOfflineBanner() {
    const pill = document.getElementById('cuet-offline-pill');
    if (pill) pill.classList.toggle('hidden', navigator.onLine);
  }

  function showView(which) {
    document.getElementById('cuet-loading-screen').classList.toggle('hidden', which !== 'loading');
    document.getElementById('cuet-login-view').classList.toggle('hidden', which !== 'login');
    document.getElementById('cuet-app-shell').classList.toggle('hidden', which !== 'app');
  }

  function refreshUserHeader() {
    if (!currentUser) return;
    const badge = document.getElementById('cuet-user-badge');
    const initials = (currentUser.full_name || currentUser.username || 'U')
      .split(/\s+/)
      .slice(0, 2)
      .map((w) => w[0] ? w[0].toUpperCase() : '')
      .join('');
    const roleLabel = currentUser.isMainAdmin
      ? 'Main App Admin'
      : currentUser.isCuetAdmin
        ? 'CUET Admin'
        : 'CUET Student';
    badge.innerHTML = `
      <div class="cuet-avatar">${esc(initials || 'U')}</div>
      <div class="cuet-sidebar-user-meta">
        <div class="cuet-user-name">${esc(currentUser.full_name || currentUser.username)}</div>
        <div class="cuet-user-role">${esc(roleLabel)}</div>
      </div>
    `;
  }

  function renderSidebarNav() {
    const navEl = document.getElementById('cuet-sidebar-nav');
    const items = currentUser.isCuetAdmin
      ? ADMIN_NAV.filter((item) => !item.mainAdminOnly || currentUser.isMainAdmin)
      : STUDENT_NAV;
    const baseHtml = items.map((item) => {
      const isAct = currentRoute === item.id || (item.id === 'mcq-practice' && currentRoute === 'practice');
      return `
      <button type="button" class="cuet-nav-btn ${isAct ? 'active' : ''}" data-cuet-nav="${item.id}">
        <i class="fa-solid ${item.icon}"></i>
        <span class="cuet-nav-label">${esc(item.label)}</span>
      </button>`;
    }).join('');

    let treeHtml = '';
    if (currentUser.isStudent && sidebarSubjectsData.length > 0) {
      treeHtml = `
        <div class="cuet-sidebar-analytics">
          <div class="cuet-sb-sec-head">
            <span>Subjects &amp; Units</span>
            <button type="button" class="cuet-btn cuet-btn-ghost" style="padding:1px 6px;font-size:0.7rem;" data-cuet-nav="unit-analytics">All</button>
          </div>
          ${sidebarSubjectsData.map((s) => `
            <div class="cuet-sb-subj-group">
              <button type="button" class="cuet-sb-subj-btn" data-sb-subj="${s.id}" ${s.is_enabled ? '' : 'disabled'} title="${esc(s.name)}">
                <span class="cuet-sb-unit-title">${esc(s.name)}</span>
                <span class="cuet-sb-pill">${s.is_enabled ? `${s.progress_percentage || 0}%` : 'Locked'}</span>
              </button>
              <div class="cuet-sb-units-list">
                ${(s.units || []).map((u) => {
                  const isActiveUnit = currentRoute === 'practice' && Number(currentParams.unit_id) === Number(u.id);
                  return `
                    <button type="button" class="cuet-sb-unit-btn ${isActiveUnit ? 'active' : ''}" data-sb-unit="${u.id}" ${u.locked ? 'disabled' : ''} title="Unit ${u.unit_number}: ${esc(u.name)}">
                      <span class="cuet-sb-unit-title">U${u.unit_number}. ${esc(u.name)}</span>
                      <span class="cuet-sb-pill" style="${u.is_completed ? 'color:var(--cuet-success);' : ''}">${u.locked ? '<i class="fa-solid fa-lock"></i>' : `${u.mastered_q}/${u.active_q}`}</span>
                    </button>
                  `;
                }).join('')}
              </div>
            </div>
          `).join('')}
        </div>
      `;
    }

    navEl.innerHTML = baseHtml + treeHtml;

    navEl.querySelectorAll('[data-cuet-nav]').forEach((btn) => {
      btn.addEventListener('click', () => {
        navigate(btn.getAttribute('data-cuet-nav'));
        closeMobileDrawer();
      });
    });
    navEl.querySelectorAll('[data-sb-subj]').forEach((btn) => {
      btn.addEventListener('click', () => {
        navigate('subject', { subject_id: Number(btn.getAttribute('data-sb-subj')) });
        closeMobileDrawer();
      });
    });
    navEl.querySelectorAll('[data-sb-unit]').forEach((btn) => {
      btn.addEventListener('click', () => {
        navigate('practice', { unit_id: Number(btn.getAttribute('data-sb-unit')) });
        closeMobileDrawer();
      });
    });

    const hubBtn = document.getElementById('cuet-hub-return-btn');
    if (hubBtn) hubBtn.classList.toggle('hidden', !currentUser.isMainAdmin);

    const notifWrap = document.getElementById('cuet-notif-wrap');
    if (notifWrap) notifWrap.classList.toggle('hidden', !currentUser.isStudent);
  }

  function navigate(route, params = {}) {
    if (!currentUser) return;
    if (currentUser.isStudent && route && !STUDENT_ALLOWED_ROUTES.has(route)) {
      if (route !== 'overview') {
        toast('Access denied: Admin routes are restricted.', 'error');
      }
      route = 'dashboard';
    }
    if (route === 'admin-users' && !currentUser.isMainAdmin) {
      toast('Only Main Application Admin can manage CUET Admin accounts.', 'error');
      route = currentUser.isCuetAdmin ? 'overview' : 'dashboard';
    }
    if (!route) route = currentUser.isCuetAdmin ? 'overview' : 'dashboard';
    currentRoute = route;
    currentParams = params || {};
    navSeq++;
    const mySeq = navSeq;
    const isStillHere = () => navSeq === mySeq;

    try {
      const hashParts = [route];
      if (params.subject_id) hashParts.push('s=' + params.subject_id);
      if (params.unit_id) hashParts.push('u=' + params.unit_id);
      window.location.hash = '#' + hashParts.join('&');
    } catch (e) {}

    renderSidebarNav();
    const container = document.getElementById('cuet-main-content');
    if (currentUser.isCuetAdmin) {
      global.CUET_ADMIN.renderAdminView(container, route, currentUser, params, isStillHere);
    } else {
      global.CUET_STUDENT.renderStudentView(container, route, currentUser, params, isStillHere);
    }
  }

  function parseInitialHash() {
    const raw = (window.location.hash || '').replace(/^#/, '');
    if (!raw) return { route: '', params: {} };
    const parts = raw.split('&');
    const route = parts[0] || '';
    const params = {};
    parts.slice(1).forEach((kv) => {
      const [k, v] = kv.split('=');
      if (k === 's') params.subject_id = Number(v);
      if (k === 'u') params.unit_id = Number(v);
    });
    return { route, params };
  }

  function closeMobileDrawer() {
    document.getElementById('cuet-sidebar').classList.remove('mobile-open');
    document.getElementById('cuet-sidebar-backdrop').classList.add('hidden');
  }

  function updateNotifBadge(count) {
    const b = document.getElementById('cuet-notif-badge');
    if (!b) return;
    const n = Number(count || 0);
    b.textContent = n > 99 ? '99+' : String(n);
    b.classList.toggle('hidden', n <= 0);
  }

  async function toggleNotificationsPopover() {
    const pop = document.getElementById('cuet-notif-popover');
    if (!pop) return;
    const opening = pop.classList.contains('hidden');
    if (!opening) {
      pop.classList.add('hidden');
      return;
    }
    pop.classList.remove('hidden');
    pop.innerHTML = `<div style="padding:20px;text-align:center;"><div class="cuet-spinner" style="margin:0 auto;"></div></div>`;
    try {
      const res = await global.CUET_API.get('/student/notifications');
      updateNotifBadge(res.unreadCount || 0);
      const list = res.notifications || [];
      pop.innerHTML = `
        <div style="padding:12px 14px;border-bottom:1px solid var(--cuet-border);display:flex;justify-content:space-between;align-items:center;">
          <strong>Notifications (${res.unreadCount || 0} unread)</strong>
          <button type="button" class="cuet-btn cuet-btn-sm cuet-btn-ghost" id="notif-read-all">Mark all read</button>
        </div>
        <div style="padding:8px;display:flex;flex-direction:column;gap:6px;">
          ${list.map((n) => `
            <button type="button" class="cuet-search-item" data-notif-id="${n.id}" data-notif-link='${esc(JSON.stringify(n.link_target || {}))}' style="background:${n.is_read ? 'transparent' : 'var(--cuet-primary-soft)'};">
              <strong style="font-size:0.84rem;">${esc(n.title)}</strong>
              <small>${esc(n.message)}</small>
              <small>${esc(formatDate(n.created_at))}</small>
            </button>
          `).join('') || '<div style="padding:14px;text-align:center;color:var(--cuet-text-muted);font-size:0.86rem;">No notifications yet.</div>'}
        </div>
      `;

      const readAllBtn = pop.querySelector('#notif-read-all');
      if (readAllBtn) {
        readAllBtn.addEventListener('click', async () => {
          await global.CUET_API.patch('/student/notifications/read-all', {});
          updateNotifBadge(0);
          pop.classList.add('hidden');
        });
      }
      pop.querySelectorAll('[data-notif-id]').forEach((item) => {
        item.addEventListener('click', async () => {
          const nid = item.getAttribute('data-notif-id');
          let target = {};
          try { target = JSON.parse(item.getAttribute('data-notif-link') || '{}'); } catch (e) {}
          await global.CUET_API.patch(`/student/notifications/${nid}/read`, {}).catch(() => {});
          pop.classList.add('hidden');
          if (target.view === 'practice' && target.unit_id) navigate('practice', { unit_id: target.unit_id });
          else if (target.view === 'notes') navigate('notes', { subject_id: target.subject_id, unit_id: target.unit_id, note_id: target.note_id });
          else if (target.view === 'mock_tests') navigate('mock-tests');
          else if (target.view === 'subject' && target.subject_id) navigate('subject', { subject_id: target.subject_id });
          else navigate('dashboard');
        });
      });
    } catch (err) {
      pop.innerHTML = `<div style="padding:14px;color:var(--cuet-danger);">${esc(err.message)}</div>`;
    }
  }

  function setupGlobalSearch() {
    const input = document.getElementById('cuet-global-search-input');
    const dropdown = document.getElementById('cuet-global-search-results');
    if (!input || !dropdown) return;

    input.addEventListener('input', () => {
      clearTimeout(searchTimer);
      const q = input.value.trim();
      if (!q) {
        dropdown.classList.add('hidden');
        dropdown.innerHTML = '';
        return;
      }
      if (!navigator.onLine) {
        dropdown.classList.remove('hidden');
        dropdown.innerHTML = `<div style="padding:10px;font-size:0.84rem;color:var(--cuet-text-muted)">Global search requires an Internet connection.</div>`;
        return;
      }
      searchTimer = setTimeout(async () => {
        try {
          const res = await global.CUET_API.get('/search?q=' + encodeURIComponent(q));
          const total = (res.subjects || []).length + (res.units || []).length + (res.questions || []).length + (res.notes || []).length;
          dropdown.classList.remove('hidden');
          if (!total) {
            dropdown.innerHTML = `<div style="padding:12px;text-align:center;color:var(--cuet-text-muted);font-size:0.85rem;">No matches found for "${esc(q)}".</div>`;
            return;
          }
          let html = '';
          if (res.subjects && res.subjects.length) {
            html += `<div class="cuet-search-group-title">Subjects</div>` +
              res.subjects.map((s) => `<button type="button" class="cuet-search-item" data-sr-type="subject" data-sid="${s.id}"><strong>${esc(s.name)}</strong><small>${esc(s.description || 'Subject')}</small></button>`).join('');
          }
          if (res.units && res.units.length) {
            html += `<div class="cuet-search-group-title">Units</div>` +
              res.units.map((u) => `<button type="button" class="cuet-search-item" data-sr-type="unit" data-sid="${u.subject_id}" data-uid="${u.id}"><strong>Unit ${u.unit_number}: ${esc(u.name)}</strong><small>${esc(u.subject_name)}</small></button>`).join('');
          }
          if (res.notes && res.notes.length) {
            html += `<div class="cuet-search-group-title">Notes</div>` +
              res.notes.map((n) => `<button type="button" class="cuet-search-item" data-sr-type="note" data-sid="${n.subject_id}" data-uid="${n.unit_id}" data-nid="${n.id}"><strong>${esc(n.title)}</strong><small>${esc(n.subject_name)} / ${esc(n.unit_name)} (${esc(n.note_type)})</small></button>`).join('');
          }
          if (res.questions && res.questions.length) {
            html += `<div class="cuet-search-group-title">MCQ Questions</div>` +
              res.questions.map((x) => `<button type="button" class="cuet-search-item" data-sr-type="mcq" data-sid="${x.subject_id}" data-uid="${x.unit_id}"><strong>${esc(x.question_text.slice(0, 95))}</strong><small>${esc(x.subject_name)} / ${esc(x.unit_name)}</small></button>`).join('');
          }
          dropdown.innerHTML = html;

          dropdown.querySelectorAll('[data-sr-type]').forEach((item) => {
            item.addEventListener('click', () => {
              const t = item.getAttribute('data-sr-type');
              const sid = Number(item.getAttribute('data-sid'));
              const uid = Number(item.getAttribute('data-uid'));
              const nid = Number(item.getAttribute('data-nid'));
              dropdown.classList.add('hidden');

              if (currentUser.isCuetAdmin) {
                if (t === 'subject' || t === 'unit') navigate('subjects');
                else if (t === 'note') navigate('notes');
                else navigate('mcqs');
              } else {
                if (t === 'subject') navigate('subject', { subject_id: sid });
                else if (t === 'unit' || t === 'mcq') navigate('practice', { unit_id: uid });
                else if (t === 'note') navigate('notes', { subject_id: sid, unit_id: uid, note_id: nid });
              }
            });
          });
        } catch (err) {
          dropdown.classList.add('hidden');
        }
      }, 260);
    });

    document.addEventListener('click', (e) => {
      if (!document.getElementById('cuet-global-search-wrap').contains(e.target)) {
        dropdown.classList.add('hidden');
      }
      const notifWrap = document.getElementById('cuet-notif-wrap');
      if (notifWrap && !notifWrap.contains(e.target)) {
        document.getElementById('cuet-notif-popover').classList.add('hidden');
      }
    });
  }

  async function enterAuthenticatedApp(user) {
    currentUser = user;
    global.CUET_API.setCachedUser(user);
    refreshUserHeader();
    showView('app');
    const initial = parseInitialHash();
    const defaultRoute = user.isCuetAdmin ? 'overview' : 'dashboard';
    navigate(initial.route || defaultRoute, initial.params);
  }

  async function init() {
    applyTheme(localStorage.getItem('cuet_theme') || 'light');
    syncOfflineBanner();
    window.addEventListener('online', syncOfflineBanner);
    window.addEventListener('offline', syncOfflineBanner);

    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.register('/cuet-sw.js', { scope: '/cuet' }).catch(() => {});
    }

    document.getElementById('cuet-theme-toggle').addEventListener('click', toggleTheme);
    document.getElementById('login-theme-toggle').addEventListener('click', toggleTheme);
    document.getElementById('cuet-modal-close').addEventListener('click', closeModal);
    document.getElementById('cuet-modal-overlay').addEventListener('click', (e) => {
      if (e.target.id === 'cuet-modal-overlay') closeModal();
    });

    // Responsive sidebar controls
    document.getElementById('cuet-menu-toggle').addEventListener('click', () => {
      const sb = document.getElementById('cuet-sidebar');
      if (window.innerWidth <= 768) {
        sb.classList.toggle('mobile-open');
        document.getElementById('cuet-sidebar-backdrop').classList.toggle('hidden', !sb.classList.contains('mobile-open'));
      } else {
        sb.classList.toggle('collapsed');
      }
    });
    document.getElementById('cuet-sidebar-close').addEventListener('click', closeMobileDrawer);
    document.getElementById('cuet-sidebar-backdrop').addEventListener('click', closeMobileDrawer);

    document.getElementById('cuet-brand-link').addEventListener('click', (e) => {
      e.preventDefault();
      navigate(currentUser && currentUser.isCuetAdmin ? 'overview' : 'dashboard');
    });

    document.getElementById('cuet-hub-return-btn').addEventListener('click', () => {
      window.location.href = '/';
    });

    document.getElementById('cuet-logout-btn').addEventListener('click', async () => {
      await global.CUET_API.post('/auth/logout', {}).catch(() => {});
      global.CUET_API.clearCuetToken();
      if (currentUser && currentUser.isMainAdmin) {
        localStorage.removeItem('edupulse_token');
        localStorage.removeItem('edupulse_user');
      }
      currentUser = null;
      window.location.hash = '';
      showView('login');
      toast('Logged out successfully.', 'info');
    });

    document.getElementById('cuet-notif-bell').addEventListener('click', toggleNotificationsPopover);
    setupGlobalSearch();

    // Password reveal button on Login screen
    document.getElementById('cuet-toggle-pw').addEventListener('click', () => {
      const pw = document.getElementById('cuet-password');
      pw.type = pw.type === 'password' ? 'text' : 'password';
    });

    // Login Form Submit
    document.getElementById('cuet-login-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const errBox = document.getElementById('cuet-login-error');
      const btn = document.getElementById('cuet-login-submit');
      errBox.classList.add('hidden');
      btn.disabled = true;

      try {
        const res = await global.CUET_API.post('/auth/login', {
          username: document.getElementById('cuet-username').value.trim(),
          password: document.getElementById('cuet-password').value,
          rememberMe: document.getElementById('cuet-remember-me').checked
        });
        if (res.tokenType === 'cuet') {
          global.CUET_API.setCuetToken(res.token);
        } else if (res.tokenType === 'main_sso') {
          localStorage.setItem('edupulse_token', res.token);
          localStorage.setItem('edupulse_user', JSON.stringify(res.user));
        }
        global.CUET_API.invalidateCache();
        window.location.hash = '';
        await enterAuthenticatedApp(res.user);
      } catch (err) {
        errBox.textContent = err.message || 'Login failed.';
        errBox.classList.remove('hidden');
      } finally {
        btn.disabled = false;
      }
    });

    // Restore Persistent Session or Offline Notes fallback
    const hasToken = Boolean(global.CUET_API.getCuetToken() || localStorage.getItem('edupulse_token'));
    if (hasToken) {
      if (!navigator.onLine) {
        const cachedNotes = await global.CUET_OFFLINE.listNotes();
        if (cachedNotes.length) {
          currentUser = {
            id: 0,
            username: 'offline',
            full_name: 'Offline Reader',
            role: 'cuet_student',
            isMainAdmin: false,
            isCuetAdmin: false,
            isStudent: true
          };
          refreshUserHeader();
          showView('app');
          navigate('notes');
          return;
        }
      }
      const cachedUser = global.CUET_API.getCachedUser();
      if (cachedUser) {
        // Instant 0ms shell & dashboard render, verify /auth/me silently in background
        enterAuthenticatedApp(cachedUser);
        global.CUET_API.getFresh('/auth/me').then((me) => {
          if (me && me.user) {
            currentUser = me.user;
            global.CUET_API.setCachedUser(me.user);
            refreshUserHeader();
          }
        }).catch((e) => {
          if (e.status === 401 || e.status === 403) {
            global.CUET_API.clearCuetToken();
            currentUser = null;
            showView('login');
          }
        });
        return;
      }
      showView('loading');
      try {
        const me = await global.CUET_API.getFresh('/auth/me');
        await enterAuthenticatedApp(me.user);
        return;
      } catch (e) {
        if (e.status === 401 || e.status === 403) {
          global.CUET_API.clearCuetToken();
        }
      }
    }

    showView('login');
  }

  function updateSidebarAnalytics(subjects) {
    if (Array.isArray(subjects)) {
      sidebarSubjectsData = subjects;
      if (currentUser && currentUser.isStudent) {
        renderSidebarNav();
      }
    }
  }

  global.CUET_APP = {
    navigate,
    refreshUserHeader,
    updateNotifBadge,
    updateSidebarAnalytics
  };

  document.addEventListener('DOMContentLoaded', init);
})(window);
