/**
 * CUET Learning Platform — Student Dashboard, Practice Runner, Notes Reader,
 * Mock Test Engine & Personal Progress Report
 */
(function (global) {
  const { esc, toast, formatDate } = global.CUET_UI;

  const state = {
    currentSubjectId: null,
    currentUnitId: null,
    practice: null, // { session, questions, subject, unit, summary, displayMode, currentIndex, reviewUnanswered }
    mock: null, // { attempt, subject_name, questions, answers, skippedSet, currentIndex, timerInterval, warn5Shown, warn1Shown, timedOutLocked }
    noteFilterSubject: ''
  };

  function fmtMarks(v) {
    return Number((Number(v) || 0).toFixed(2));
  }

  function cleanupMockTimer() {
    if (state.mock) {
      if (state.mock.timerInterval) {
        clearInterval(state.mock.timerInterval);
        state.mock.timerInterval = null;
      }
      if (state.mock.syncTimer) {
        clearTimeout(state.mock.syncTimer);
        state.mock.syncTimer = null;
      }
      if (state.mock.visHandler) {
        document.removeEventListener('visibilitychange', state.mock.visHandler);
        state.mock.visHandler = null;
      }
    }
  }

  function renderStudentView(container, route, user, params = {}, isStillHere) {
    if (route !== 'mock-runner') {
      cleanupMockTimer();
    }
    switch (route) {
      case 'dashboard':
      case 'student-dashboard':
        return renderDashboard(container, user, isStillHere);
      case 'mcq-practice':
        return renderMcqPracticeHub(container, params, isStillHere);
      case 'unit-analytics':
        return renderUnitAnalytics(container, isStillHere);
      case 'subject':
        return renderSubjectDetail(container, params.subject_id || state.currentSubjectId, isStillHere);
      case 'practice':
        return renderUnitPracticeSetup(container, params.unit_id || state.currentUnitId, isStillHere);
      case 'notes':
        return renderNotesLibrary(container, params, isStillHere);
      case 'mock-tests':
        return renderMockTestsList(container, isStillHere);
      case 'progress-report':
        return renderProgressReport(container, isStillHere);
      case 'profile':
        return renderProfile(container, user);
      default:
        return renderDashboard(container, user, isStillHere);
    }
  }

  // =========================================================================
  // 1. STUDENT LEARNING DASHBOARD
  // =========================================================================
  async function renderDashboard(container, user, isStillHere) {
    if (!navigator.onLine) {
      container.innerHTML = `
        <div class="cuet-alert cuet-alert-warning">
          <strong>You are currently offline.</strong> MCQ Practice and Mock Tests require an Internet connection, while your previously viewed Study Notes remain accessible offline.
        </div>
        <div class="cuet-card">
          <button type="button" class="cuet-btn cuet-btn-primary" id="off-go-notes"><i class="fa-solid fa-book-open"></i> Open Cached Offline Notes</button>
        </div>
      `;
      container.querySelector('#off-go-notes').addEventListener('click', () => global.CUET_APP.navigate('notes'));
      return;
    }

    try {
      await global.CUET_API.swrMany(['/student/dashboard'], ([data]) => {
      const a = data.analytics || {};
      const q = data.dailyQuote || {};
      const lastU = data.lastAttendedUnitReview || null;
      const unitList = data.unitAnalytics || [];
      global.CUET_APP.updateNotifBadge(data.unreadNotifications || 0);
      global.CUET_APP.updateSidebarAnalytics(data.subjects || []);

      container.innerHTML = `
        <div class="cuet-hero-banner">
          <div>
            <div style="font-size:0.78rem;letter-spacing:0.08em;text-transform:uppercase;opacity:0.85;font-weight:700;">Student Learning Dashboard</div>
            <h1 style="font-size:1.6rem;margin-top:4px;">Welcome, ${esc(data.student.full_name || user.full_name)}</h1>
            <div class="cuet-actions-row" style="margin-top:12px;">
              ${data.continueLearning ? `
                <button type="button" class="cuet-btn" style="background:#ffffff;color:#0f766e;" id="btn-continue-learning">
                  <i class="fa-solid fa-play"></i> Continue Learning: ${esc(data.continueLearning.subject_name)} &bull; U${data.continueLearning.unit_number}
                </button>
              ` : ''}
              <button type="button" class="cuet-btn" style="background:rgba(255,255,255,0.16);color:#fff;border-color:rgba(255,255,255,0.3);" id="btn-dash-mocks">
                <i class="fa-solid fa-stopwatch"></i> Attend Mock Tests
              </button>
            </div>
          </div>
          <div class="cuet-quote-box">
            <div style="font-size:0.72rem;text-transform:uppercase;letter-spacing:0.08em;opacity:0.85;font-weight:700;margin-bottom:4px;"><i class="fa-solid fa-sparkles"></i> Daily Motivational Quote</div>
            <div>&ldquo;${esc(q.quote)}&rdquo;</div>
            <div style="margin-top:4px;font-size:0.78rem;opacity:0.85;">&mdash; ${esc(q.author)}</div>
          </div>
        </div>

        <div class="cuet-kpi-grid">
          <div class="cuet-kpi-card"><div><div class="cuet-kpi-label">Questions Attempted</div><div class="cuet-kpi-val">${a.total_questions_attempted || 0}</div></div><div class="cuet-kpi-icon"><i class="fa-solid fa-pen-to-square"></i></div></div>
          <div class="cuet-kpi-card"><div><div class="cuet-kpi-label">Correct Answers</div><div class="cuet-kpi-val" style="color:var(--cuet-success)">${a.correct_answers || 0}</div></div><div class="cuet-kpi-icon" style="background:var(--cuet-success-soft);color:var(--cuet-success);"><i class="fa-solid fa-check"></i></div></div>
          <div class="cuet-kpi-card"><div><div class="cuet-kpi-label">Wrong Answers</div><div class="cuet-kpi-val" style="color:var(--cuet-danger)">${a.wrong_answers || 0}</div></div><div class="cuet-kpi-icon" style="background:var(--cuet-danger-soft);color:var(--cuet-danger);"><i class="fa-solid fa-xmark"></i></div></div>
          <div class="cuet-kpi-card"><div><div class="cuet-kpi-label">Accuracy</div><div class="cuet-kpi-val">${a.accuracy_percentage || 0}%</div></div><div class="cuet-kpi-icon" style="background:var(--cuet-accent-soft);color:var(--cuet-accent);"><i class="fa-solid fa-bullseye"></i></div></div>
          <div class="cuet-kpi-card"><div><div class="cuet-kpi-label">Completed Units</div><div class="cuet-kpi-val" style="color:var(--cuet-success)">${a.completed_units || 0}</div></div><div class="cuet-kpi-icon" style="background:var(--cuet-success-soft);color:var(--cuet-success);"><i class="fa-solid fa-circle-check"></i></div></div>
          <div class="cuet-kpi-card"><div><div class="cuet-kpi-label">Pending Units</div><div class="cuet-kpi-val" style="color:var(--cuet-warning)">${a.pending_units || 0}</div></div><div class="cuet-kpi-icon" style="background:var(--cuet-warning-soft);color:var(--cuet-warning);"><i class="fa-solid fa-hourglass-half"></i></div></div>
        </div>

        <div class="cuet-card">
          <div class="cuet-card-header">
            <h2 class="cuet-card-title">Available Subjects</h2>
            <span class="cuet-badge cuet-badge-muted">${(data.subjects || []).length} Assigned</span>
          </div>
          <div class="cuet-grid-2">
            ${(data.subjects || []).map((s) => `
              <div class="cuet-card ${s.is_enabled ? '' : 'cuet-locked-card'}" style="box-shadow:none;background:var(--cuet-surface-alt);">
                <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:10px;margin-bottom:8px;">
                  <div>
                    <h3 style="font-size:1.12rem;">${esc(s.name)}</h3>
                    <p style="margin:4px 0 0;font-size:0.84rem;color:var(--cuet-text-muted);">${esc(s.description || 'CUET Subject Curriculum')}</p>
                  </div>
                  <span class="cuet-badge ${s.is_enabled ? 'cuet-badge-success' : 'cuet-badge-warning'}">
                    <i class="fa-solid ${s.is_enabled ? 'fa-unlock' : 'fa-lock'}"></i> ${s.is_enabled ? 'Active' : 'Locked'}
                  </span>
                </div>
                <div style="display:flex;justify-content:space-between;font-size:0.82rem;margin:10px 0 6px;">
                  <span>Subject Progress</span>
                  <strong>${s.progress_percentage}% (${s.completed_units}/${s.total_units} Units Completed)</strong>
                </div>
                <div class="cuet-progress-track" style="margin-bottom:12px;"><div class="cuet-progress-fill" style="width:${s.progress_percentage}%"></div></div>
                <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;font-size:0.8rem;color:var(--cuet-text-muted);">
                  <span>Total Units: <strong>${s.total_units}</strong> &bull; Pending: <strong>${s.pending_units}</strong></span>
                  ${s.is_enabled
                    ? `<button type="button" class="cuet-btn cuet-btn-sm cuet-btn-primary" data-open-subj="${s.id}">Open Subject <i class="fa-solid fa-arrow-right"></i></button>`
                    : `<button type="button" class="cuet-btn cuet-btn-sm cuet-btn-secondary" disabled><i class="fa-solid fa-lock"></i> Locked by Admin</button>`}
                </div>
              </div>
            `).join('') || '<p style="color:var(--cuet-text-muted)">No subjects assigned to your account yet.</p>'}
          </div>
        </div>

        <div class="cuet-grid-2">
          <div class="cuet-card">
            <div class="cuet-card-header">
              <h2 class="cuet-card-title">Performance Analytics</h2>
              <button type="button" class="cuet-btn cuet-btn-sm cuet-btn-secondary" id="btn-dash-report">Detailed Report</button>
            </div>
            <div style="display:flex;flex-direction:column;gap:12px;">
              <div>
                <div style="display:flex;justify-content:space-between;font-size:0.85rem;margin-bottom:4px;"><span>Practice Accuracy</span><strong>${a.accuracy_percentage || 0}%</strong></div>
                <div class="cuet-progress-track"><div class="cuet-progress-fill" style="width:${a.accuracy_percentage || 0}%"></div></div>
              </div>
              <div>
                <div style="display:flex;justify-content:space-between;font-size:0.85rem;margin-bottom:4px;"><span>Average Mock Test Accuracy (${a.total_mocks_taken || 0} Tests)</span><strong>${a.avg_mock_accuracy || 0}%</strong></div>
                <div class="cuet-progress-track"><div class="cuet-progress-fill" style="width:${a.avg_mock_accuracy || 0}%"></div></div>
              </div>
            </div>
            <h3 style="font-size:0.92rem;margin:18px 0 8px;">Recently Attended Practice &amp; Tests</h3>
            <div style="display:flex;flex-direction:column;gap:8px;font-size:0.83rem;">
              ${(data.recentMocks || []).slice(0, 3).map((m) => `
                <div style="padding:8px 10px;border-radius:10px;background:var(--cuet-surface-alt);display:flex;justify-content:space-between;align-items:center;">
                  <span><i class="fa-solid fa-stopwatch"></i> <strong>${esc(m.test_name)}</strong> (${esc(m.subject_name)})</span>
                  <span class="cuet-badge cuet-badge-info">${fmtMarks(m.score)}/${fmtMarks(m.total_possible_marks || m.total_questions)} (${m.accuracy}%)</span>
                </div>
              `).join('')}
              ${(data.recentPractice || []).slice(0, 3).map((p) => `
                <div style="padding:8px 10px;border-radius:10px;background:var(--cuet-surface-alt);display:flex;justify-content:space-between;align-items:center;gap:8px;">
                  <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(p.subject_name)} / ${esc(p.unit_name)}: ${esc(p.question_text)}</span>
                  <span class="cuet-badge ${p.is_correct ? 'cuet-badge-success' : 'cuet-badge-danger'}">${p.is_correct ? 'Correct' : 'Wrong'}</span>
                </div>
              `).join('')}
              ${!(data.recentMocks || []).length && !(data.recentPractice || []).length ? '<p style="color:var(--cuet-text-muted);margin:0;">Start practicing a unit to see your recent history here.</p>' : ''}
            </div>
          </div>

          <div class="cuet-card">
            <div class="cuet-card-header"><h2 class="cuet-card-title">Recent Notifications</h2></div>
            <div style="display:flex;flex-direction:column;gap:8px;">
              ${(data.notifications || []).map((n) => `
                <div style="padding:10px 12px;border-radius:10px;border:1px solid var(--cuet-border);background:${n.is_read ? 'var(--cuet-surface-alt)' : 'var(--cuet-primary-soft)'};">
                  <div style="font-weight:700;font-size:0.86rem;">${esc(n.title)}</div>
                  <div style="font-size:0.81rem;color:var(--cuet-text-muted);margin-top:3px;">${esc(n.message)}</div>
                </div>
              `).join('') || '<p style="color:var(--cuet-text-muted)">You are all caught up!</p>'}
            </div>
          </div>
        </div>

        ${lastU ? `
          <div class="cuet-card">
            <div class="cuet-card-header">
              <div>
                <h2 class="cuet-card-title"><i class="fa-solid fa-clock-rotate-left"></i> Last Attended Unit Review</h2>
                <p style="margin:3px 0 0;font-size:0.84rem;color:var(--cuet-text-muted);">${esc(lastU.subject_name)} &bull; Unit ${lastU.unit_number}: <strong>${esc(lastU.unit_name)}</strong></p>
              </div>
              <div class="cuet-actions-row">
                <button type="button" class="cuet-btn cuet-btn-sm cuet-btn-secondary" data-open-subj="${lastU.subject_id}">Open Subject</button>
                <button type="button" class="cuet-btn cuet-btn-sm cuet-btn-secondary" data-dash-unit-notes="${lastU.subject_id}:${lastU.unit_id}"><i class="fa-solid fa-file-lines"></i> Notes</button>
                <button type="button" class="cuet-btn cuet-btn-sm cuet-btn-primary" data-dash-practice="${lastU.unit_id}"><i class="fa-solid fa-play"></i> Practice Unit</button>
              </div>
            </div>
            <div class="cuet-kpi-grid" style="margin-bottom:14px;">
              <div class="cuet-kpi-card"><div><div class="cuet-kpi-label">Mastered MCQs</div><div class="cuet-kpi-val">${lastU.mastered_q} / ${lastU.active_q}</div></div></div>
              <div class="cuet-kpi-card"><div><div class="cuet-kpi-label">Attempts</div><div class="cuet-kpi-val">${lastU.attempts_count}</div></div></div>
              <div class="cuet-kpi-card"><div><div class="cuet-kpi-label">Correct</div><div class="cuet-kpi-val" style="color:var(--cuet-success)">${lastU.correct_attempts}</div></div></div>
              <div class="cuet-kpi-card"><div><div class="cuet-kpi-label">Wrong</div><div class="cuet-kpi-val" style="color:var(--cuet-danger)">${lastU.wrong_attempts}</div></div></div>
              <div class="cuet-kpi-card"><div><div class="cuet-kpi-label">Unit Accuracy</div><div class="cuet-kpi-val">${lastU.accuracy}%</div></div></div>
            </div>
            ${(lastU.recentAttempts || []).length ? `
              <div style="display:flex;flex-direction:column;gap:8px;">
                ${lastU.recentAttempts.map((ra) => `
                  <div style="padding:10px 12px;border:1px solid var(--cuet-border);border-radius:10px;background:var(--cuet-surface-alt);">
                    <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:4px;">
                      <strong style="font-size:0.86rem;">${esc(ra.question_text || '')}</strong>
                      <span class="cuet-badge ${ra.is_correct ? 'cuet-badge-success' : 'cuet-badge-danger'}">${ra.is_correct ? 'Correct' : `Wrong (Picked ${ra.selected_option}, Ans ${ra.correct_option})`}</span>
                    </div>
                    ${ra.quick_note ? `<div style="font-size:0.8rem;color:var(--cuet-text-muted);"><strong>Quick Note:</strong> ${esc(ra.quick_note)}</div>` : ''}
                  </div>
                `).join('')}
              </div>
            ` : `<p style="margin:0;font-size:0.86rem;color:var(--cuet-text-muted);">You opened this unit recently — click <strong>Practice Unit</strong> to start answering MCQs.</p>`}
          </div>
        ` : ''}

        <div class="cuet-card">
          <div class="cuet-card-header">
            <div>
              <h2 class="cuet-card-title"><i class="fa-solid fa-chart-bar"></i> Subject &amp; Unit-Based Review</h2>
              <p style="margin:3px 0 0;font-size:0.84rem;color:var(--cuet-text-muted);">Live accuracy and mastery across all assigned subjects and units. Click any item to open.</p>
            </div>
            <button type="button" class="cuet-btn cuet-btn-sm cuet-btn-secondary" id="btn-dash-unit-analytics">Full Analytics View</button>
          </div>
          <div class="cuet-table-wrap">
            <table class="cuet-table">
              <thead><tr><th>Subject</th><th>Unit</th><th>Mastered / MCQs</th><th>Attempts</th><th>Correct / Wrong</th><th>Accuracy</th><th>Status</th><th>Action</th></tr></thead>
              <tbody>
                ${unitList.map((u) => `
                  <tr>
                    <td><strong>${esc(u.subject_name)}</strong></td>
                    <td>Unit ${u.unit_number}: ${esc(u.name)}</td>
                    <td>${u.mastered_q} / ${u.active_q} (${u.completion_percentage}%)</td>
                    <td>${u.attempts_count}</td>
                    <td><span style="color:var(--cuet-success)">${u.correct_attempts}</span> / <span style="color:var(--cuet-danger)">${u.wrong_attempts}</span></td>
                    <td><strong>${u.accuracy}%</strong></td>
                    <td><span class="cuet-badge ${u.locked ? 'cuet-badge-warning' : u.is_completed ? 'cuet-badge-success' : 'cuet-badge-info'}">${u.locked ? 'Locked' : u.is_completed ? 'Completed' : 'Pending'}</span></td>
                    <td>
                      ${u.locked
                        ? '<span class="cuet-badge cuet-badge-muted"><i class="fa-solid fa-lock"></i> Locked</span>'
                        : `<button type="button" class="cuet-btn cuet-btn-sm cuet-btn-primary" data-dash-practice="${u.id}">Practice</button>`}
                    </td>
                  </tr>
                `).join('') || '<tr><td colspan="8" style="text-align:center;color:var(--cuet-text-muted)">No units assigned yet.</td></tr>'}
              </tbody>
            </table>
          </div>
        </div>
      `;

      if (data.continueLearning && container.querySelector('#btn-continue-learning')) {
        container.querySelector('#btn-continue-learning').addEventListener('click', () => {
          global.CUET_APP.navigate('practice', { unit_id: data.continueLearning.unit_id });
        });
      }
      container.querySelector('#btn-dash-mocks').addEventListener('click', () => global.CUET_APP.navigate('mock-tests'));
      container.querySelector('#btn-dash-report').addEventListener('click', () => global.CUET_APP.navigate('progress-report'));
      container.querySelector('#btn-dash-unit-analytics').addEventListener('click', () => global.CUET_APP.navigate('unit-analytics'));
      container.querySelectorAll('[data-dash-practice]').forEach((b) => {
        b.addEventListener('click', () => global.CUET_APP.navigate('practice', { unit_id: Number(b.getAttribute('data-dash-practice')) }));
      });
      container.querySelectorAll('[data-dash-unit-notes]').forEach((b) => {
        b.addEventListener('click', () => {
          const [sid, uid] = b.getAttribute('data-dash-unit-notes').split(':').map(Number);
          global.CUET_APP.navigate('notes', { subject_id: sid, unit_id: uid });
        });
      });
      container.querySelectorAll('[data-open-subj]').forEach((b) => {
        b.addEventListener('click', () => {
          state.currentSubjectId = Number(b.getAttribute('data-open-subj'));
          global.CUET_APP.navigate('subject', { subject_id: state.currentSubjectId });
        });
      });

      // Quietly warm Mock Tests & Study Notes cache when browser is idle so tab switches are instant
      if (navigator.onLine && global.CUET_API.prefetch) {
        const warm = () => global.CUET_API.prefetch(['/student/mock-tests', '/student/notes?']);
        if (typeof global.requestIdleCallback === 'function') global.requestIdleCallback(warm, { timeout: 1500 });
        else setTimeout(warm, 600);
      }
      }, isStillHere);
    } catch (err) {
      container.innerHTML = `<div class="cuet-alert cuet-alert-danger">${esc(err.message)}</div>`;
    }
  }

  // =========================================================================
  // 1A. MCQ ATTENDING SESSION HUB (Sidebar -> MCQ Practice)
  // =========================================================================
  async function renderMcqPracticeHub(container, params = {}, isStillHere) {
    if (!navigator.onLine) {
      container.innerHTML = `
        <div class="cuet-alert cuet-alert-danger">
          <i class="fa-solid fa-wifi-slash"></i> <strong>Internet Connection Required:</strong> MCQ Practice requires an active Internet connection. Offline access is available for cached Study Notes only.
        </div>
      `;
      return;
    }

    try {
      await global.CUET_API.swrMany(['/student/dashboard'], ([data]) => {
        const subjects = data.subjects || [];
        const units = data.unitAnalytics || [];
        const cl = data.continueLearning || null;
        global.CUET_APP.updateSidebarAnalytics(subjects);

        const selectedSubjId = params && params.subject_id ? Number(params.subject_id) : null;
        const selectedSubject = selectedSubjId
          ? subjects.find((s) => Number(s.id) === selectedSubjId)
          : null;

        if (!selectedSubject) {
          // STEP 1: Show Assigned Subjects first
          container.innerHTML = `
            <div class="cuet-page-header">
              <div>
                <h1 class="cuet-page-title">MCQ Practice &mdash; Select Subject</h1>
                <p class="cuet-page-sub">Choose a subject below to view its units and attend MCQ practice sessions.</p>
              </div>
              <span class="cuet-badge cuet-badge-muted">${subjects.length} Assigned Subject${subjects.length === 1 ? '' : 's'}</span>
            </div>

            ${cl ? `
              <div class="cuet-card" style="background:linear-gradient(135deg, var(--cuet-primary-soft), var(--cuet-accent-soft));border-color:var(--cuet-primary);">
                <div style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:12px;">
                  <div>
                    <div style="font-size:0.75rem;font-weight:700;text-transform:uppercase;letter-spacing:0.06em;color:var(--cuet-primary);">Resume Last Session</div>
                    <h2 style="font-size:1.12rem;margin:3px 0 0;">${esc(cl.subject_name)} &mdash; Unit ${cl.unit_number}: ${esc(cl.unit_name)}</h2>
                  </div>
                  <button type="button" class="cuet-btn cuet-btn-primary" data-mp-start="${cl.unit_id}">
                    <i class="fa-solid fa-play"></i> Continue Practice
                  </button>
                </div>
              </div>
            ` : ''}

            <div class="cuet-grid-2">
              ${subjects.map((s) => {
                const subUnits = s.units || units.filter((u) => Number(u.subject_id) === Number(s.id));
                const totalMcqs = s.total_questions != null
                  ? Number(s.total_questions)
                  : subUnits.reduce((acc, u) => acc + Number(u.active_q || 0), 0);
                return `
                  <div class="cuet-card ${s.is_enabled ? 'cuet-mp-subj-card' : 'cuet-locked-card'}" ${s.is_enabled ? `data-mp-open-subj="${s.id}" role="button" tabindex="0" style="cursor:pointer;display:flex;flex-direction:column;justify-content:space-between;gap:14px;"` : 'style="display:flex;flex-direction:column;justify-content:space-between;gap:14px;"'}>
                    <div>
                      <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:10px;margin-bottom:8px;">
                        <div>
                          <h2 style="font-size:1.15rem;margin-bottom:4px;">${esc(s.name)}</h2>
                          <p style="font-size:0.84rem;color:var(--cuet-text-muted);margin:0;">${esc(s.description || 'CUET Subject Curriculum')}</p>
                        </div>
                        <span class="cuet-badge ${s.is_enabled ? 'cuet-badge-success' : 'cuet-badge-warning'}">
                          ${s.is_enabled ? '<i class="fa-solid fa-unlock"></i> Active' : '<i class="fa-solid fa-lock"></i> Locked'}
                        </span>
                      </div>
                      <div style="display:flex;justify-content:space-between;font-size:0.8rem;color:var(--cuet-text-muted);margin:12px 0 6px;">
                        <span>${s.total_units || subUnits.length} Units &bull; ${totalMcqs} MCQs</span>
                        <span><strong>${s.progress_percentage || 0}%</strong> (${s.completed_units || 0}/${s.total_units || subUnits.length} Units Done)</span>
                      </div>
                      <div class="cuet-progress-track"><div class="cuet-progress-fill" style="width:${s.progress_percentage || 0}%"></div></div>
                    </div>
                    <div class="cuet-actions-row" style="justify-content:space-between;align-items:center;">
                      <span style="font-size:0.81rem;color:var(--cuet-text-muted);">
                        Practice Accuracy: <strong>${s.practice_accuracy || 0}%</strong>
                      </span>
                      ${s.is_enabled
                        ? `<button type="button" class="cuet-btn cuet-btn-sm cuet-btn-primary" data-mp-open-subj="${s.id}">
                             View Units <i class="fa-solid fa-arrow-right"></i>
                           </button>`
                        : `<button type="button" class="cuet-btn cuet-btn-sm cuet-btn-secondary" disabled><i class="fa-solid fa-lock"></i> Locked</button>`}
                    </div>
                  </div>
                `;
              }).join('') || '<div class="cuet-card"><p style="margin:0;color:var(--cuet-text-muted);">No subjects assigned yet.</p></div>'}
            </div>
          `;

          container.querySelectorAll('[data-mp-open-subj]').forEach((el) => {
            const openSubj = (e) => {
              if (e) e.stopPropagation();
              const sid = Number(el.getAttribute('data-mp-open-subj'));
              global.CUET_APP.navigate('mcq-practice', { subject_id: sid });
            };
            el.addEventListener('click', openSubj);
            if (el.getAttribute('role') === 'button') {
              el.addEventListener('keydown', (e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  openSubj(e);
                }
              });
            }
          });
          container.querySelectorAll('[data-mp-start]').forEach((b) => {
            b.addEventListener('click', () => global.CUET_APP.navigate('practice', { unit_id: Number(b.getAttribute('data-mp-start')) }));
          });
          return;
        }

        // STEP 2: Show Units of Selected Subject so Student can Attend MCQs
        const subjectUnits = selectedSubject.units || units.filter((u) => Number(u.subject_id) === Number(selectedSubject.id));
        const totalMcqs = selectedSubject.total_questions != null
          ? Number(selectedSubject.total_questions)
          : subjectUnits.reduce((acc, u) => acc + Number(u.active_q || 0), 0);

        container.innerHTML = `
          <div class="cuet-page-header">
            <div>
              <button type="button" class="cuet-btn cuet-btn-sm cuet-btn-secondary" id="mp-back-subjects" style="margin-bottom:8px;">
                <i class="fa-solid fa-arrow-left"></i> All Subjects
              </button>
              <h1 class="cuet-page-title">${esc(selectedSubject.name)} &mdash; Units</h1>
              <p class="cuet-page-sub">
                ${selectedSubject.total_units || subjectUnits.length} Units &bull; ${totalMcqs} MCQs &bull;
                Completed: <strong>${selectedSubject.completed_units || 0}/${selectedSubject.total_units || subjectUnits.length}</strong> (${selectedSubject.progress_percentage || 0}%)
              </p>
            </div>
            ${subjects.length > 1 ? `
              <select id="mp-switch-subj" class="cuet-select" style="max-width:240px;">
                ${subjects.filter((s) => s.is_enabled).map((s) => `<option value="${s.id}" ${Number(s.id) === Number(selectedSubject.id) ? 'selected' : ''}>${esc(s.name)}</option>`).join('')}
              </select>
            ` : ''}
          </div>

          ${!selectedSubject.is_enabled ? `
            <div class="cuet-alert cuet-alert-warning"><i class="fa-solid fa-lock"></i> This subject is currently locked by Admin.</div>
          ` : `
            <div class="cuet-grid-3">
              ${subjectUnits.map((u) => `
                <div class="cuet-card ${u.locked ? 'cuet-locked-card' : ''}" style="display:flex;flex-direction:column;justify-content:space-between;gap:12px;">
                  <div>
                    <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;margin-bottom:6px;">
                      <span class="cuet-badge cuet-badge-info">Unit ${u.unit_number}</span>
                      <span class="cuet-badge ${u.locked ? 'cuet-badge-warning' : u.is_completed ? 'cuet-badge-success' : 'cuet-badge-muted'}">
                        ${u.locked ? '<i class="fa-solid fa-lock"></i> Locked' : u.is_completed ? 'Completed' : 'Pending'}
                      </span>
                    </div>
                    <h3 style="font-size:1.02rem;margin-bottom:4px;">${esc(u.name)}</h3>
                    <div style="font-size:0.81rem;color:var(--cuet-text-muted);margin-bottom:8px;">
                      ${u.active_q} MCQs &bull; Mastered: <strong>${u.mastered_q}/${u.active_q}</strong> (${u.completion_percentage}%)
                    </div>
                    <div class="cuet-progress-track"><div class="cuet-progress-fill" style="width:${u.completion_percentage}%"></div></div>
                  </div>
                  <div class="cuet-actions-row">
                    ${u.locked
                      ? `<button type="button" class="cuet-btn cuet-btn-sm cuet-btn-secondary" disabled><i class="fa-solid fa-lock"></i> Locked</button>`
                      : `<button type="button" class="cuet-btn cuet-btn-sm cuet-btn-primary" data-mp-start="${u.id}" ${u.active_q === 0 ? 'disabled' : ''}>
                           <i class="fa-solid fa-play"></i> ${u.active_q === 0 ? 'No MCQs Yet' : 'Attend MCQs'}
                         </button>`}
                  </div>
                </div>
              `).join('') || '<div class="cuet-card"><p style="margin:0;color:var(--cuet-text-muted);">No units available under this subject yet.</p></div>'}
            </div>
          `}
        `;

        container.querySelector('#mp-back-subjects').addEventListener('click', () => global.CUET_APP.navigate('mcq-practice'));
        const sw = container.querySelector('#mp-switch-subj');
        if (sw) {
          sw.addEventListener('change', (e) => global.CUET_APP.navigate('mcq-practice', { subject_id: Number(e.target.value) }));
        }
        container.querySelectorAll('[data-mp-start]').forEach((b) => {
          b.addEventListener('click', () => global.CUET_APP.navigate('practice', { unit_id: Number(b.getAttribute('data-mp-start')) }));
        });
      }, isStillHere);
    } catch (err) {
      container.innerHTML = `<div class="cuet-alert cuet-alert-danger">${esc(err.message)}</div>`;
    }
  }

  // =========================================================================
  // 1B. DEDICATED UNIT & SUBJECT ANALYTICS VIEW (Click-to-Navigate)
  // =========================================================================
  async function renderUnitAnalytics(container, isStillHere) {
    if (!navigator.onLine) {
      container.innerHTML = `<div class="cuet-alert cuet-alert-warning">Connect to the Internet to load live Unit &amp; Subject Analytics.</div>`;
      return;
    }
    try {
      await global.CUET_API.swrMany(['/student/dashboard'], ([data]) => {
        const subjects = data.subjects || [];
        const units = data.unitAnalytics || [];
        global.CUET_APP.updateSidebarAnalytics(subjects);

        const draw = (filterSubj = '') => {
          const shownUnits = filterSubj ? units.filter((u) => String(u.subject_id) === String(filterSubj)) : units;
          container.innerHTML = `
            <div class="cuet-page-header">
              <div>
                <h1 class="cuet-page-title">Unit &amp; Subject Analytics</h1>
                <p class="cuet-page-sub">Complete subject and unit performance breakdown with 1-click navigation to Practice, Notes &amp; Subjects.</p>
              </div>
              <select id="ua-subj-filter" class="cuet-select" style="max-width:250px;">
                <option value="">All Assigned Subjects (${subjects.length})</option>
                ${subjects.map((s) => `<option value="${s.id}" ${String(filterSubj) === String(s.id) ? 'selected' : ''}>${esc(s.name)}</option>`).join('')}
              </select>
            </div>

            <div class="cuet-grid-2">
              ${subjects.map((s) => `
                <div class="cuet-card ${s.is_enabled ? '' : 'cuet-locked-card'}">
                  <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:8px;">
                    <h3 style="font-size:1.08rem;">${esc(s.name)}</h3>
                    <span class="cuet-badge ${s.is_enabled ? 'cuet-badge-success' : 'cuet-badge-warning'}">${s.is_enabled ? 'Active' : 'Locked'}</span>
                  </div>
                  <div style="font-size:0.84rem;color:var(--cuet-text-muted);display:flex;flex-wrap:wrap;gap:12px;margin-bottom:10px;">
                    <span>Units: <strong>${s.completed_units}/${s.total_units}</strong></span>
                    <span>Mastery: <strong>${s.progress_percentage}%</strong></span>
                    <span>Practice Accuracy: <strong>${s.practice_accuracy || 0}%</strong> (${s.practice_correct || 0}/${s.practice_attempts || 0})</span>
                    <span>Mocks: <strong>${s.mock_count || 0}</strong> (Avg ${s.avg_mock_accuracy || 0}%)</span>
                  </div>
                  <div class="cuet-progress-track" style="margin-bottom:12px;"><div class="cuet-progress-fill" style="width:${s.progress_percentage}%"></div></div>
                  <div class="cuet-actions-row">
                    ${s.is_enabled
                      ? `<button type="button" class="cuet-btn cuet-btn-sm cuet-btn-primary" data-ua-subj="${s.id}">Open Subject Units</button>
                         <button type="button" class="cuet-btn cuet-btn-sm cuet-btn-secondary" data-ua-notes="${s.id}:">Subject Notes</button>`
                      : `<button type="button" class="cuet-btn cuet-btn-sm cuet-btn-secondary" disabled><i class="fa-solid fa-lock"></i> Locked</button>`}
                  </div>
                </div>
              `).join('')}
            </div>

            <div class="cuet-card">
              <div class="cuet-card-header"><h2 class="cuet-card-title">All Units Breakdown (${shownUnits.length})</h2></div>
              <div class="cuet-table-wrap">
                <table class="cuet-table">
                  <thead><tr><th>Subject</th><th>Unit</th><th>Mastered / MCQs</th><th>Attempts</th><th>Correct / Wrong</th><th>Accuracy</th><th>Status</th><th>Navigate</th></tr></thead>
                  <tbody>
                    ${shownUnits.map((u) => `
                      <tr>
                        <td><strong>${esc(u.subject_name)}</strong></td>
                        <td>Unit ${u.unit_number}: ${esc(u.name)}</td>
                        <td>
                          <div style="display:flex;align-items:center;gap:8px;">
                            <span>${u.mastered_q}/${u.active_q}</span>
                            <div class="cuet-progress-track" style="max-width:90px;"><div class="cuet-progress-fill" style="width:${u.completion_percentage}%"></div></div>
                          </div>
                        </td>
                        <td>${u.attempts_count}</td>
                        <td><span style="color:var(--cuet-success)">${u.correct_attempts}</span> / <span style="color:var(--cuet-danger)">${u.wrong_attempts}</span></td>
                        <td><strong>${u.accuracy}%</strong></td>
                        <td><span class="cuet-badge ${u.locked ? 'cuet-badge-warning' : u.is_completed ? 'cuet-badge-success' : 'cuet-badge-info'}">${u.locked ? 'Locked' : u.is_completed ? 'Completed' : 'Pending'}</span></td>
                        <td>
                          ${u.locked
                            ? '<span class="cuet-badge cuet-badge-muted">Locked</span>'
                            : `<div class="cuet-actions-row">
                                 <button type="button" class="cuet-btn cuet-btn-sm cuet-btn-primary" data-ua-practice="${u.id}">Practice</button>
                                 <button type="button" class="cuet-btn cuet-btn-sm cuet-btn-secondary" data-ua-notes="${u.subject_id}:${u.id}">Notes</button>
                               </div>`}
                        </td>
                      </tr>
                    `).join('') || '<tr><td colspan="8" style="text-align:center;">No units found.</td></tr>'}
                  </tbody>
                </table>
              </div>
            </div>
          `;

          container.querySelector('#ua-subj-filter').addEventListener('change', (e) => draw(e.target.value));
          container.querySelectorAll('[data-ua-subj]').forEach((b) => {
            b.addEventListener('click', () => global.CUET_APP.navigate('subject', { subject_id: Number(b.getAttribute('data-ua-subj')) }));
          });
          container.querySelectorAll('[data-ua-practice]').forEach((b) => {
            b.addEventListener('click', () => global.CUET_APP.navigate('practice', { unit_id: Number(b.getAttribute('data-ua-practice')) }));
          });
          container.querySelectorAll('[data-ua-notes]').forEach((b) => {
            b.addEventListener('click', () => {
              const [sid, uid] = b.getAttribute('data-ua-notes').split(':');
              global.CUET_APP.navigate('notes', { subject_id: Number(sid), unit_id: uid ? Number(uid) : undefined });
            });
          });
        };

        draw();
      }, isStillHere);
    } catch (err) {
      container.innerHTML = `<div class="cuet-alert cuet-alert-danger">${esc(err.message)}</div>`;
    }
  }

  // =========================================================================
  // 2. SUBJECT DETAIL & UNITS
  // =========================================================================
  async function renderSubjectDetail(container, subjectId, isStillHere) {
    if (!subjectId) return global.CUET_APP.navigate('dashboard');
    state.currentSubjectId = Number(subjectId);
    try {
      await global.CUET_API.swrMany([`/student/subjects/${subjectId}`], ([res]) => {
      const sub = res.subject;
      const units = res.units || [];

      container.innerHTML = `
        <div class="cuet-page-header">
          <div>
            <button type="button" class="cuet-btn cuet-btn-sm cuet-btn-secondary" id="subj-back-dash" style="margin-bottom:8px;"><i class="fa-solid fa-arrow-left"></i> Back to Dashboard</button>
            <h1 class="cuet-page-title">${esc(sub.name)} ${sub.locked ? '<span class="cuet-badge cuet-badge-warning"><i class="fa-solid fa-lock"></i> Locked</span>' : ''}</h1>
            <p class="cuet-page-sub">${esc(sub.description || 'Units, MCQ Practice & Study Notes')}</p>
          </div>
          <div class="cuet-actions-row">
            <button type="button" class="cuet-btn cuet-btn-secondary" id="subj-go-notes"><i class="fa-solid fa-book-open"></i> Subject Notes</button>
            <button type="button" class="cuet-btn cuet-btn-accent" id="subj-go-mock"><i class="fa-solid fa-stopwatch"></i> Mock Tests</button>
          </div>
        </div>

        <div style="display:flex;flex-direction:column;gap:12px;">
          ${units.map((u) => `
            <div class="cuet-card ${u.locked ? 'cuet-locked-card' : ''}">
              <div style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:12px;">
                <div>
                  <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                    <h3 style="font-size:1.06rem;">Unit ${u.unit_number}: ${esc(u.name)}</h3>
                    ${u.locked
                      ? '<span class="cuet-badge cuet-badge-warning"><i class="fa-solid fa-lock"></i> Locked</span>'
                      : u.is_completed
                        ? '<span class="cuet-badge cuet-badge-success"><i class="fa-solid fa-circle-check"></i> Completed</span>'
                        : '<span class="cuet-badge cuet-badge-info">In Progress / Pending</span>'}
                  </div>
                  <p style="margin:4px 0 8px;color:var(--cuet-text-muted);font-size:0.85rem;">${esc(u.description || '')}</p>
                  <div style="font-size:0.82rem;color:var(--cuet-text-muted);">
                    Mastered: <strong>${u.mastered_questions} / ${u.total_questions}</strong> MCQs (${u.completion_percentage}%) &bull; Notes: <strong>${u.notes_count}</strong>
                  </div>
                </div>
                <div class="cuet-actions-row">
                  ${u.locked ? `
                    <button type="button" class="cuet-btn cuet-btn-secondary" disabled><i class="fa-solid fa-lock"></i> Unit Locked</button>
                  ` : `
                    <button type="button" class="cuet-btn cuet-btn-secondary" data-unit-notes="${u.id}"><i class="fa-solid fa-file-lines"></i> Notes (${u.notes_count})</button>
                    <button type="button" class="cuet-btn cuet-btn-primary" data-unit-practice="${u.id}">
                      <i class="fa-solid fa-play"></i> ${u.active_session_id ? 'Resume / Practice' : 'Start Practice'}
                    </button>
                  `}
                </div>
              </div>
            </div>
          `).join('') || '<div class="cuet-card"><p style="color:var(--cuet-text-muted);margin:0;">No units available under this subject yet.</p></div>'}
        </div>
      `;

      container.querySelector('#subj-back-dash').addEventListener('click', () => global.CUET_APP.navigate('dashboard'));
      container.querySelector('#subj-go-notes').addEventListener('click', () => global.CUET_APP.navigate('notes', { subject_id: sub.id }));
      container.querySelector('#subj-go-mock').addEventListener('click', () => global.CUET_APP.navigate('mock-tests'));
      container.querySelectorAll('[data-unit-practice]').forEach((b) => {
        b.addEventListener('click', () => global.CUET_APP.navigate('practice', { unit_id: Number(b.getAttribute('data-unit-practice')) }));
      });
      container.querySelectorAll('[data-unit-notes]').forEach((b) => {
        b.addEventListener('click', () => global.CUET_APP.navigate('notes', { subject_id: sub.id, unit_id: Number(b.getAttribute('data-unit-notes')) }));
      });
      }, isStillHere);
    } catch (err) {
      container.innerHTML = `<div class="cuet-alert cuet-alert-danger">${esc(err.message)}</div>`;
    }
  }

  // =========================================================================
  // 3. UNIT MCQ PRACTICE (Resume / New Session / One vs All / Quick Note Rule)
  // =========================================================================
  async function renderUnitPracticeSetup(container, unitId, isStillHere) {
    if (!navigator.onLine) {
      container.innerHTML = `
        <div class="cuet-alert cuet-alert-danger">
          <i class="fa-solid fa-wifi-slash"></i> <strong>Internet Connection Required:</strong> Unit MCQ Practice requires an active Internet connection. Offline access is supported for Study Notes only.
        </div>
        <button type="button" class="cuet-btn cuet-btn-secondary" id="off-back"><i class="fa-solid fa-book-open"></i> Open Cached Notes</button>
      `;
      container.querySelector('#off-back').addEventListener('click', () => global.CUET_APP.navigate('notes'));
      return;
    }

    if (!unitId) return global.CUET_APP.navigate('dashboard');
    state.currentUnitId = Number(unitId);

    try {
      await global.CUET_API.swrMany([`/student/units/${unitId}/practice/status`], ([res]) => {
      const sum = res.summary || {};

      container.innerHTML = `
        <div class="cuet-page-header">
          <div>
            <button type="button" class="cuet-btn cuet-btn-sm cuet-btn-secondary" id="pr-back-subj" style="margin-bottom:8px;"><i class="fa-solid fa-arrow-left"></i> ${esc(res.subject.name)}</button>
            <h1 class="cuet-page-title">Unit ${res.unit.unit_number}: ${esc(res.unit.name)} &mdash; Practice Mode</h1>
            <p class="cuet-page-sub">Unit completes when every active MCQ in this unit is answered correctly at least once.</p>
          </div>
          <span class="cuet-badge ${sum.is_completed ? 'cuet-badge-success' : 'cuet-badge-info'}">${sum.is_completed ? 'Unit Completed' : 'Completion Pending'}</span>
        </div>

        <div class="cuet-kpi-grid">
          <div class="cuet-kpi-card"><div><div class="cuet-kpi-label">Total Questions</div><div class="cuet-kpi-val">${sum.total_questions}</div></div></div>
          <div class="cuet-kpi-card"><div><div class="cuet-kpi-label">Questions Attempted</div><div class="cuet-kpi-val">${sum.questions_attempted}</div></div></div>
          <div class="cuet-kpi-card"><div><div class="cuet-kpi-label">Correct Answers</div><div class="cuet-kpi-val" style="color:var(--cuet-success)">${sum.correct_answers}</div></div></div>
          <div class="cuet-kpi-card"><div><div class="cuet-kpi-label">Wrong Answers</div><div class="cuet-kpi-val" style="color:var(--cuet-danger)">${sum.wrong_answers}</div></div></div>
          <div class="cuet-kpi-card"><div><div class="cuet-kpi-label">Not Yet Answered Correctly</div><div class="cuet-kpi-val" style="color:var(--cuet-warning)">${sum.not_yet_mastered}</div></div></div>
        </div>

        <div class="cuet-card">
          <div class="cuet-card-header"><h2 class="cuet-card-title">Start or Resume Practice</h2></div>
          <div class="cuet-actions-row">
            ${res.activeSession ? `
              <button type="button" class="cuet-btn cuet-btn-primary" id="pr-resume-btn">
                <i class="fa-solid fa-play"></i> Resume Session (${res.activeSession.correct_count + res.activeSession.wrong_count}/${res.activeSession.total_questions} answered)
              </button>
            ` : ''}
            <button type="button" class="cuet-btn ${res.activeSession ? 'cuet-btn-secondary' : 'cuet-btn-primary'}" id="pr-new-btn">
              <i class="fa-solid fa-shuffle"></i> Start New Shuffled Session
            </button>
          </div>
        </div>

        <div class="cuet-card">
          <div class="cuet-card-header"><h2 class="cuet-card-title">Previous Practice Sessions</h2></div>
          <div class="cuet-table-wrap">
            <table class="cuet-table">
              <thead><tr><th>Started</th><th>Questions</th><th>Correct</th><th>Wrong</th><th>Status</th></tr></thead>
              <tbody>
                ${(res.history || []).map((h) => `
                  <tr>
                    <td><small>${esc(formatDate(h.started_at))}</small></td>
                    <td>${h.total_questions}</td>
                    <td style="color:var(--cuet-success)"><strong>${h.correct_count}</strong></td>
                    <td style="color:var(--cuet-danger)"><strong>${h.wrong_count}</strong></td>
                    <td><span class="cuet-badge ${h.status === 'completed' ? 'cuet-badge-success' : 'cuet-badge-info'}">${esc(h.status)}</span></td>
                  </tr>
                `).join('') || '<tr><td colspan="5" style="text-align:center;color:var(--cuet-text-muted)">No previous sessions in this unit.</td></tr>'}
              </tbody>
            </table>
          </div>
        </div>
      `;

      container.querySelector('#pr-back-subj').addEventListener('click', () => {
        global.CUET_APP.navigate('subject', { subject_id: res.subject.id });
      });

      const launchSession = async (mode) => {
        if (!navigator.onLine) return toast('Internet connection required for MCQ practice.', 'error');
        const dMode = 'one';
        try {
          const started = await global.CUET_API.post(`/student/units/${unitId}/practice/start`, {
            mode,
            display_mode: dMode
          });
          state.practice = {
            subject: started.subject,
            unit: started.unit,
            session: started.session,
            questions: started.questions || [],
            summary: started.summary,
            displayMode: dMode,
            currentIndex: Math.min(started.session.current_index || 0, Math.max(0, (started.questions || []).length - 1))
          };
          renderPracticeRunner(container);
        } catch (err) { toast(err.message, 'error'); }
      };

      if (container.querySelector('#pr-resume-btn')) {
        container.querySelector('#pr-resume-btn').addEventListener('click', () => launchSession('resume'));
      }
      container.querySelector('#pr-new-btn').addEventListener('click', () => launchSession('new'));
      }, isStillHere);
    } catch (err) {
      container.innerHTML = `<div class="cuet-alert cuet-alert-danger">${esc(err.message)}</div>`;
    }
  }

  function renderQuestionBlock(q, idx, total) {
    const letters = ['A', 'B', 'C', 'D'];
    const optMap = { A: q.option_a, B: q.option_b, C: q.option_c, D: q.option_d };
    const hasQuickNote = Boolean((q.quick_note || '').trim());

    let quickNoteHtml = '';
    if (q.answered && hasQuickNote) {
      if (!q.is_correct) {
        // WRONG answer -> automatically visible without extra click
        quickNoteHtml = `
          <div class="cuet-quick-note-box">
            <strong><i class="fa-solid fa-lightbulb"></i> Quick Note:</strong>
            <div style="margin-top:4px;">${esc(q.quick_note)}</div>
          </div>
        `;
      } else {
        // CORRECT answer -> collapsible View Quick Note
        quickNoteHtml = `
          <div style="margin-top:12px;">
            <button type="button" class="cuet-btn cuet-btn-sm cuet-btn-secondary" data-toggle-qn="${q.id}">
              <i class="fa-solid fa-note-sticky"></i> View Quick Note
            </button>
            <div id="qn-box-${q.id}" class="cuet-quick-note-box hidden">
              <strong><i class="fa-solid fa-lightbulb"></i> Quick Note:</strong>
              <div style="margin-top:4px;">${esc(q.quick_note)}</div>
            </div>
          </div>
        `;
      }
    }

    return `
      <div class="cuet-mcq-card" data-q-card="${q.id}">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:10px;">
          <span class="cuet-badge cuet-badge-muted">Question ${idx + 1} of ${total}</span>
          ${q.answered ? `<span class="cuet-badge ${q.is_correct ? 'cuet-badge-success' : 'cuet-badge-danger'}">${q.is_correct ? 'Correct Answer' : `Wrong (Correct: ${q.correct_option})`}</span>` : ''}
        </div>
        <div style="font-size:1.03rem;font-weight:600;line-height:1.55;">${esc(q.question_text)}</div>
        <div class="cuet-option-list">
          ${letters.map((L) => {
            let cls = '';
            if (q.answered) {
              if (L === q.correct_option) cls = 'correct';
              else if (L === q.selected_option && !q.is_correct) cls = 'wrong';
            }
            return `
              <button type="button" class="cuet-option-btn ${cls}" data-pick-q="${q.id}" data-pick-opt="${L}" ${q.answered ? 'disabled' : ''}>
                <span class="cuet-option-letter">${L}</span>
                <span>${esc(optMap[L])}</span>
              </button>
            `;
          }).join('')}
        </div>
        ${quickNoteHtml}
      </div>
    `;
  }

  function renderPracticeRunner(container) {
    const p = state.practice;
    if (!p || !p.questions.length) return renderUnitPracticeSetup(container, state.currentUnitId);

    let posTimer = null;
    const syncPosition = () => {
      clearTimeout(posTimer);
      posTimer = setTimeout(() => {
        global.CUET_API.patch(`/student/practice/${p.session.id}/position`, { current_index: p.currentIndex }).catch(() => {});
      }, 300);
    };

    const getMetricsHtml = () => {
      const sum = p.summary || {};
      const pct = sum.total_questions > 0 ? Math.min(100, Math.round(((sum.mastered_questions || 0) / sum.total_questions) * 100)) : 0;
      return {
        pct,
        masteryHtml: `Unit Mastery: <strong>${sum.mastered_questions || 0} / ${sum.total_questions || p.questions.length}</strong> answered correctly at least once (${pct}%)`,
        scoreHtml: `Session Score: <strong>${p.session.correct_count || 0}</strong> Correct &bull; <strong>${p.session.wrong_count || 0}</strong> Wrong`
      };
    };

    const initialMetrics = getMetricsHtml();
    container.innerHTML = `
      <div class="cuet-page-header">
        <div>
          <button type="button" class="cuet-btn cuet-btn-sm cuet-btn-secondary" id="runner-exit" style="margin-bottom:6px;"><i class="fa-solid fa-arrow-left"></i> Unit Practice Overview</button>
          <h1 class="cuet-page-title">${esc(p.subject.name)} &mdash; Unit ${p.unit.unit_number}: ${esc(p.unit.name)}</h1>
        </div>
      </div>

      <div class="cuet-card" style="padding:14px 18px;">
        <div style="display:flex;justify-content:space-between;flex-wrap:wrap;gap:8px;font-size:0.84rem;margin-bottom:6px;">
          <span id="pr-mastery-label">${initialMetrics.masteryHtml}</span>
          <span id="pr-sess-score">${initialMetrics.scoreHtml}</span>
        </div>
        <div class="cuet-progress-track"><div id="pr-mastery-fill" class="cuet-progress-fill" style="width:${initialMetrics.pct}%"></div></div>
      </div>

      <div id="pr-q-slot"></div>
      <div class="cuet-actions-row" style="justify-content:space-between;margin-top:12px;">
        <button type="button" class="cuet-btn cuet-btn-secondary" id="pr-prev-q"><i class="fa-solid fa-arrow-left"></i> Previous</button>
        <button type="button" class="cuet-btn cuet-btn-primary" id="pr-next-q">Next Question <i class="fa-solid fa-arrow-right"></i></button>
      </div>
    `;

    const qSlot = container.querySelector('#pr-q-slot');
    const prevBtn = container.querySelector('#pr-prev-q');
    const nextBtn = container.querySelector('#pr-next-q');
    const masteryLabel = container.querySelector('#pr-mastery-label');
    const sessScoreEl = container.querySelector('#pr-sess-score');
    const masteryFill = container.querySelector('#pr-mastery-fill');

    const syncMetricsDom = () => {
      const m = getMetricsHtml();
      if (masteryLabel) masteryLabel.innerHTML = m.masteryHtml;
      if (sessScoreEl) sessScoreEl.innerHTML = m.scoreHtml;
      if (masteryFill) masteryFill.style.width = `${m.pct}%`;
    };

    const updateQuestionSlot = () => {
      const curQ = p.questions[p.currentIndex];
      qSlot.innerHTML = renderQuestionBlock(curQ, p.currentIndex, p.questions.length);
      prevBtn.disabled = p.currentIndex === 0;
      nextBtn.disabled = p.currentIndex >= p.questions.length - 1;
    };

    container.querySelector('#runner-exit').addEventListener('click', () => {
      clearTimeout(posTimer);
      renderUnitPracticeSetup(container, p.unit.id);
    });

    prevBtn.addEventListener('click', () => {
      if (p.currentIndex > 0) {
        p.currentIndex--;
        updateQuestionSlot();
        syncPosition();
      }
    });
    nextBtn.addEventListener('click', () => {
      if (p.currentIndex < p.questions.length - 1) {
        p.currentIndex++;
        updateQuestionSlot();
        syncPosition();
      }
    });

    // Event delegation on #pr-q-slot avoids rebinding listeners on every question switch
    qSlot.addEventListener('click', async (e) => {
      const toggleBtn = e.target.closest('[data-toggle-qn]');
      if (toggleBtn) {
        const box = qSlot.querySelector('#qn-box-' + toggleBtn.getAttribute('data-toggle-qn'));
        if (box) box.classList.toggle('hidden');
        return;
      }

      const pickBtn = e.target.closest('[data-pick-q]');
      if (!pickBtn || pickBtn.disabled) return;
      if (!navigator.onLine) return toast('Internet connection required to submit MCQ answers.', 'error');

      const qId = Number(pickBtn.getAttribute('data-pick-q'));
      const opt = pickBtn.getAttribute('data-pick-opt');
      const targetQ = p.questions.find((x) => x.id === qId);
      if (!targetQ || targetQ.answered) return;

      // Instant zero-lag local evaluation when answer key is loaded in memory
      if (targetQ.correct_option) {
        const prevCorrectCount = p.session.correct_count || 0;
        const prevWrongCount = p.session.wrong_count || 0;
        const isCorrectLocal = opt === targetQ.correct_option;

        targetQ.answered = true;
        targetQ.locked = true;
        targetQ.selected_option = opt;
        targetQ.is_correct = isCorrectLocal;
        if (isCorrectLocal) p.session.correct_count = prevCorrectCount + 1;
        else p.session.wrong_count = prevWrongCount + 1;

        updateQuestionSlot();
        syncMetricsDom();

        global.CUET_API.post(`/student/practice/${p.session.id}/answer`, {
          question_id: qId,
          selected_option: opt,
          current_index: p.currentIndex
        }).then((res) => {
          targetQ.correct_option = res.correct_option;
          targetQ.quick_note = res.quick_note || targetQ.quick_note || '';
          p.session = res.session;
          if (res.summary) p.summary = res.summary;
          syncMetricsDom();
        }).catch((err) => {
          if (err && err.status === 409) return; // already recorded
          targetQ.answered = false;
          targetQ.locked = false;
          targetQ.selected_option = null;
          p.session.correct_count = prevCorrectCount;
          p.session.wrong_count = prevWrongCount;
          toast(err.message || 'Failed to save answer.', 'error');
          if (state.practice === p) {
            updateQuestionSlot();
            syncMetricsDom();
          }
        });
        return;
      }

      // Fallback if question lacked local answer key
      qSlot.querySelectorAll(`[data-pick-q="${qId}"]`).forEach((b) => (b.disabled = true));
      try {
        const res = await global.CUET_API.post(`/student/practice/${p.session.id}/answer`, {
          question_id: qId,
          selected_option: opt,
          current_index: p.currentIndex
        });
        targetQ.answered = true;
        targetQ.locked = true;
        targetQ.selected_option = res.selected_option;
        targetQ.is_correct = res.is_correct;
        targetQ.correct_option = res.correct_option;
        targetQ.quick_note = res.quick_note || '';
        p.session = res.session;
        if (res.summary) p.summary = res.summary;
        updateQuestionSlot();
        syncMetricsDom();
      } catch (err) {
        toast(err.message, 'error');
        updateQuestionSlot();
      }
    });

    updateQuestionSlot();
  }

  // =========================================================================
  // 4. STUDENT NOTES LIBRARY & READER (with Offline Cache Support)
  // =========================================================================
  async function renderNotesLibrary(container, params = {}, isStillHere) {
    if (params.note_id && navigator.onLine) {
      return openNoteReader(container, params.note_id, params);
    }

    try {
      const renderList = (notes, isOfflineView) => {
      container.innerHTML = `
        <div class="cuet-page-header">
          <div>
            <h1 class="cuet-page-title">Study Notes ${isOfflineView ? '<span class="cuet-badge cuet-badge-warning">Offline Cached</span>' : ''}</h1>
            <p class="cuet-page-sub">${isOfflineView ? 'Viewing notes cached earlier on this device.' : 'Read formatted text notes or view & download unit PDFs (cached for offline reading).'}</p>
          </div>
        </div>

        <div class="cuet-grid-3">
          ${notes.map((n) => `
            <div class="cuet-card" style="display:flex;flex-direction:column;justify-content:space-between;gap:12px;">
              <div>
                <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:8px;">
                  <span class="cuet-badge ${n.note_type === 'pdf' ? 'cuet-badge-danger' : 'cuet-badge-info'}">${esc((n.note_type || 'note').toUpperCase())}</span>
                  <small style="color:var(--cuet-text-muted)">${n.view_count || 0} views</small>
                </div>
                <h3 style="font-size:1.02rem;margin-bottom:4px;">${esc(n.title)}</h3>
                <div style="font-size:0.82rem;color:var(--cuet-text-muted);">${esc(n.subject_name || '')} &bull; Unit ${n.unit_number || ''}: ${esc(n.unit_name || '')}</div>
              </div>
              <div class="cuet-actions-row">
                <button type="button" class="cuet-btn cuet-btn-sm cuet-btn-primary" data-read-note="${n.id}"><i class="fa-solid fa-book-open"></i> Read Note</button>
              </div>
            </div>
          `).join('') || `<div class="cuet-card"><p style="color:var(--cuet-text-muted);margin:0;">${isOfflineView ? 'No offline cached notes found yet. Open a note while online to cache it.' : 'No study notes available for your assigned unlocked units yet.'}</p></div>`}
        </div>
      `;

      container.querySelectorAll('[data-read-note]').forEach((b) => {
        b.addEventListener('click', () => openNoteReader(container, Number(b.getAttribute('data-read-note')), params));
      });
      };

      if (navigator.onLine) {
        const qs = new URLSearchParams();
        if (params.subject_id) qs.set('subject_id', params.subject_id);
        if (params.unit_id) qs.set('unit_id', params.unit_id);
        await global.CUET_API.swrMany(['/student/notes?' + qs.toString()], ([res]) => {
          renderList(res.notes || [], false);
        }, isStillHere);
      } else {
        const notes = await global.CUET_OFFLINE.listNotes();
        renderList(notes, true);
      }
    } catch (err) {
      container.innerHTML = `<div class="cuet-alert cuet-alert-danger">${esc(err.message)}</div>`;
    }
  }

  async function openNoteReader(container, noteId, backParams = {}) {
    global.CUET_UI.setLoadingBar(true);
    try {
      let note = null;
      let pdfBlobUrl = '';

      if (navigator.onLine) {
        const res = await global.CUET_API.get(`/student/notes/${noteId}`);
        note = res.note;
        await global.CUET_OFFLINE.saveNote(note);
        if (note.note_type === 'pdf') {
          pdfBlobUrl = '/api/cuet' + global.CUET_API.buildAuthQueryUrl(`/notes/${note.id}/pdf`).replace('/notes/', '/student/notes/');
        }
      } else {
        note = await global.CUET_OFFLINE.getNote(noteId);
        if (!note) throw new Error('This note is not cached for offline viewing.');
        if (note.note_type === 'pdf') {
          const cachedPdf = await global.CUET_OFFLINE.getPdfBlob(noteId);
          if (cachedPdf && cachedPdf.blob) {
            pdfBlobUrl = URL.createObjectURL(cachedPdf.blob);
          }
        }
      }

      container.innerHTML = `
        <div class="cuet-page-header cuet-no-print">
          <div>
            <button type="button" class="cuet-btn cuet-btn-sm cuet-btn-secondary" id="nr-back" style="margin-bottom:8px;"><i class="fa-solid fa-arrow-left"></i> Back to Notes</button>
            <h1 class="cuet-page-title">${esc(note.title)}</h1>
            <p class="cuet-page-sub">${esc(note.subject_name)} &bull; Unit ${note.unit_number}: ${esc(note.unit_name)}</p>
          </div>
          <div class="cuet-actions-row">
            ${note.note_type === 'pdf'
              ? `<button type="button" class="cuet-btn cuet-btn-primary" id="nr-dl-pdf"><i class="fa-solid fa-download"></i> Download PDF (Save Offline)</button>`
              : `<button type="button" class="cuet-btn cuet-btn-primary" id="nr-print-text"><i class="fa-solid fa-print"></i> Download / Print PDF</button>`}
          </div>
        </div>

        ${note.note_type === 'pdf' ? (
          pdfBlobUrl
            ? `<iframe class="cuet-pdf-frame" src="${esc(pdfBlobUrl)}" title="${esc(note.title)}"></iframe>`
            : `<div class="cuet-alert cuet-alert-warning">PDF offline cache missing. Click "Download PDF" while online to cache it offline.</div>`
        ) : `
          <div class="cuet-card">
            <div class="cuet-note-reader-body">${note.content_html || ''}</div>
          </div>
        `}
      `;

      container.querySelector('#nr-back').addEventListener('click', () => renderNotesLibrary(container, backParams));
      if (note.note_type === 'pdf' && container.querySelector('#nr-dl-pdf')) {
        container.querySelector('#nr-dl-pdf').addEventListener('click', async () => {
          try {
            const blob = await global.CUET_API.downloadWithAuth(`/student/notes/${note.id}/pdf?download=1`, note.pdf_filename || 'cuet-note.pdf');
            await global.CUET_OFFLINE.savePdfBlob(note.id, blob, note.pdf_filename || 'cuet-note.pdf');
            toast('PDF downloaded and saved for offline reading.', 'success');
          } catch (e) { toast(e.message, 'error'); }
        });
      }
      if (note.note_type === 'text' && container.querySelector('#nr-print-text')) {
        container.querySelector('#nr-print-text').addEventListener('click', async () => {
          if (navigator.onLine) {
            await global.CUET_API.post(`/student/notes/${note.id}/download-track`, {}).catch(() => {});
          }
          window.print();
        });
      }
    } catch (err) {
      container.innerHTML = `<div class="cuet-alert cuet-alert-danger">${esc(err.message)}</div>`;
    } finally {
      global.CUET_UI.setLoadingBar(false);
    }
  }

  // =========================================================================
  // 5. MOCK TEST SYSTEM
  // =========================================================================
  async function renderMockTestsList(container, isStillHere) {
    if (!navigator.onLine) {
      container.innerHTML = `<div class="cuet-alert cuet-alert-danger"><i class="fa-solid fa-wifi-slash"></i> <strong>Internet Connection Required:</strong> Mock Tests require an active Internet connection.</div>`;
      return;
    }

    try {
      await global.CUET_API.swrMany(['/student/mock-tests'], ([res]) => {
      const tests = res.mockTests || [];
      const attempts = res.attempts || [];

      container.innerHTML = `
        <div class="cuet-page-header">
          <div>
            <h1 class="cuet-page-title">Mock Tests</h1>
            <p class="cuet-page-sub">Subject-wide full-length practice exams drawn randomly from all unlocked units.</p>
          </div>
        </div>

        <div class="cuet-grid-2">
          ${tests.map((t) => `
            <div class="cuet-card">
              <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:10px;">
                <div>
                  <span class="cuet-badge cuet-badge-info" style="margin-bottom:6px;">${esc(t.subject_name)}</span>
                  <h3 style="font-size:1.1rem;">${esc(t.name)}</h3>
                </div>
                <span class="cuet-badge cuet-badge-muted">${t.is_timed ? `${t.time_limit_minutes} Mins` : 'Unlimited Time'}</span>
              </div>
              <div style="margin:12px 0;font-size:0.84rem;color:var(--cuet-text-muted);display:flex;flex-wrap:wrap;gap:12px;">
                <span><i class="fa-solid fa-circle-question"></i> ${Math.min(t.question_count, t.available_questions)} Questions (${t.available_questions} in pool)</span>
                <span><i class="fa-solid fa-scale-balanced"></i> Marking: +${fmtMarks(t.marks_per_correct != null ? t.marks_per_correct : 1)} / ${Number(t.negative_marks_per_wrong || 0) > 0 ? '-' + fmtMarks(t.negative_marks_per_wrong) : '0'}</span>
                <span><i class="fa-solid fa-infinity"></i> Attempts: ${t.my_attempts} (Unlimited)</span>
              </div>
              <button type="button" class="cuet-btn cuet-btn-primary" data-open-mt="${t.id}" ${t.available_questions === 0 ? 'disabled' : ''}>
                ${t.available_questions === 0 ? 'No Questions Yet' : 'View Instructions & Start'}
              </button>
            </div>
          `).join('') || '<div class="cuet-card"><p style="color:var(--cuet-text-muted);margin:0;">No mock tests are available right now.</p></div>'}
        </div>

        <div class="cuet-card">
          <div class="cuet-card-header"><h2 class="cuet-card-title">My Mock Test History</h2></div>
          <div class="cuet-table-wrap">
            <table class="cuet-table">
              <thead><tr><th>Date</th><th>Test Name</th><th>Subject</th><th>Score</th><th>Accuracy</th><th>Action</th></tr></thead>
              <tbody>
                ${attempts.filter((a) => a.status === 'completed').map((a) => `
                  <tr>
                    <td><small>${esc(formatDate(a.submitted_at))}</small></td>
                    <td><strong>${esc(a.test_name)}</strong></td>
                    <td>${esc(a.subject_name || '')}</td>
                    <td>${fmtMarks(a.score)} / ${fmtMarks(a.total_possible_marks || a.total_questions)}</td>
                    <td><span class="cuet-badge cuet-badge-info">${a.accuracy}%</span></td>
                    <td><button type="button" class="cuet-btn cuet-btn-sm cuet-btn-secondary" data-review-att="${a.id}">Review Answers</button></td>
                  </tr>
                `).join('') || '<tr><td colspan="6" style="text-align:center;color:var(--cuet-text-muted)">No mock tests completed yet.</td></tr>'}
              </tbody>
            </table>
          </div>
        </div>
      `;

      container.querySelectorAll('[data-open-mt]').forEach((b) => {
        b.addEventListener('click', () => {
          const id = Number(b.getAttribute('data-open-mt'));
          const prefetched = tests.find((x) => x.id === id) || null;
          renderMockInstructions(container, id, prefetched);
        });
      });
      container.querySelectorAll('[data-review-att]').forEach((b) => {
        b.addEventListener('click', () => renderMockReviewFromServer(container, Number(b.getAttribute('data-review-att'))));
      });
      }, isStillHere);
    } catch (err) {
      container.innerHTML = `<div class="cuet-alert cuet-alert-danger">${esc(err.message)}</div>`;
    }
  }

  async function renderMockInstructions(container, testId, prefetchedTest = null) {
    try {
      let mt = null;
      if (prefetchedTest) {
        const actualCount = Math.min(Number(prefetchedTest.question_count || 0), Number(prefetchedTest.available_questions || 0));
        const posM = Number(prefetchedTest.marks_per_correct != null ? prefetchedTest.marks_per_correct : 1);
        mt = Object.assign({}, prefetchedTest, {
          marks_per_correct: posM,
          negative_marks_per_wrong: Number(prefetchedTest.negative_marks_per_wrong || 0),
          actual_question_count: actualCount,
          total_marks: Number((actualCount * posM).toFixed(2))
        });
      } else {
        global.CUET_UI.setLoadingBar(true);
        const res = await global.CUET_API.get(`/student/mock-tests/${testId}/instructions`);
        global.CUET_UI.setLoadingBar(false);
        mt = res.mockTest;
      }

      container.innerHTML = `
        <div class="cuet-card" style="max-width:740px;margin:0 auto;">
          <button type="button" class="cuet-btn cuet-btn-sm cuet-btn-secondary" id="inst-back" style="margin-bottom:12px;"><i class="fa-solid fa-arrow-left"></i> Back to Mock Tests</button>
          <span class="cuet-badge cuet-badge-info" style="margin-bottom:8px;">${esc(mt.subject_name)}</span>
          <h1 class="cuet-page-title">${esc(mt.name)} &mdash; Test Instructions</h1>

          ${mt.actual_question_count < mt.question_count ? `
            <div class="cuet-alert cuet-alert-info" style="margin-top:12px;">
              This test is configured for ${mt.question_count} questions; currently <strong>${mt.actual_question_count}</strong> active questions are available across unlocked units and will be included.
            </div>
          ` : ''}

          <div class="cuet-kpi-grid" style="margin:18px 0;">
            <div class="cuet-kpi-card"><div><div class="cuet-kpi-label">Total Questions</div><div class="cuet-kpi-val">${mt.actual_question_count}</div></div></div>
            <div class="cuet-kpi-card"><div><div class="cuet-kpi-label">Total Marks</div><div class="cuet-kpi-val">${fmtMarks(mt.total_marks)}</div></div></div>
            <div class="cuet-kpi-card"><div><div class="cuet-kpi-label">Time Duration</div><div class="cuet-kpi-val" style="font-size:1.25rem;">${mt.is_timed ? `${mt.time_limit_minutes} Mins` : 'Unlimited'}</div></div></div>
          </div>

          <ul style="line-height:1.8;padding-left:20px;margin-bottom:20px;font-size:0.93rem;">
            <li><strong>Correct Answer:</strong> +${fmtMarks(mt.marks_per_correct)} Mark${Number(mt.marks_per_correct) === 1 ? '' : 's'}</li>
            <li><strong>Wrong Answer:</strong> ${Number(mt.negative_marks_per_wrong || 0) > 0 ? `<span style="color:var(--cuet-danger);font-weight:700;">-${fmtMarks(mt.negative_marks_per_wrong)} Negative Mark${Number(mt.negative_marks_per_wrong) === 1 ? '' : 's'}</span>` : '0 Marks (<strong>No Negative Marking</strong>)'}</li>
            <li><strong>Unanswered Questions:</strong> 0 Marks (no marks awarded or deducted)</li>
            <li><strong>Attempts:</strong> Unlimited attempts allowed; previous results are preserved.</li>
            <li>Questions are drawn randomly from all enabled units of <strong>${esc(mt.subject_name)}</strong>.</li>
            ${mt.is_timed ? `<li><strong>Timer Policy:</strong> ${mt.auto_submit_on_timeout ? 'Test will automatically submit when the countdown reaches 00:00.' : 'After timeout, answer selection locks and you must submit manually.'} Warnings appear at 5 minutes and 1 minute remaining.</li>` : ''}
          </ul>

          <button type="button" class="cuet-btn cuet-btn-primary cuet-btn-block" id="inst-start-btn"><i class="fa-solid fa-play"></i> Start Mock Test Now</button>
        </div>
      `;

      container.querySelector('#inst-back').addEventListener('click', () => renderMockTestsList(container));
      const startBtn = container.querySelector('#inst-start-btn');
      startBtn.addEventListener('click', async () => {
        if (!navigator.onLine) return toast('Internet connection required.', 'error');
        if (startBtn.disabled) return;
        startBtn.disabled = true;
        const origHtml = startBtn.innerHTML;
        startBtn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Preparing Questions...';
        try {
          const started = await global.CUET_API.post(`/student/mock-tests/${testId}/start`, {});
          state.mock = {
            attempt: started.attempt,
            subject_name: started.subject_name,
            questions: started.questions || [],
            answers: {},
            pendingSet: {},
            pendingClear: new Set(),
            syncTimer: null,
            visHandler: null,
            submitting: false,
            skippedSet: new Set(),
            currentIndex: 0,
            reviewFilterUnanswered: false,
            timerInterval: null,
            warn5Shown: false,
            warn1Shown: false,
            timedOutLocked: false
          };
          startMockTimer(container);
          renderMockRunner(container);
        } catch (err) {
          startBtn.disabled = false;
          startBtn.innerHTML = origHtml;
          toast(err.message, 'error');
        }
      });
    } catch (err) {
      global.CUET_UI.setLoadingBar(false);
      container.innerHTML = `<div class="cuet-alert cuet-alert-danger">${esc(err.message)}</div>`;
    }
  }

  function startMockTimer(container) {
    cleanupMockTimer();
    const m = state.mock;
    if (!m || !m.attempt.is_timed || !m.attempt.time_limit_minutes) return;

    const endMs = new Date(m.attempt.started_at).getTime() + m.attempt.time_limit_minutes * 60000;
    const tick = () => {
      const remSec = Math.max(0, Math.floor((endMs - Date.now()) / 1000));
      const mins = Math.floor(remSec / 60);
      const secs = remSec % 60;
      const timerEl = document.getElementById('cuet-mock-timer');
      if (timerEl) {
        timerEl.textContent = `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
        timerEl.className = 'cuet-timer-pill ' + (remSec <= 60 ? 'critical' : remSec <= 300 ? 'warn' : '');
      }

      if (remSec <= 300 && remSec > 60 && !m.warn5Shown) {
        m.warn5Shown = true;
        toast('5 minutes remaining in your Mock Test!', 'info');
      }
      if (remSec <= 60 && remSec > 0 && !m.warn1Shown) {
        m.warn1Shown = true;
        toast('Final warning: Less than 1 minute remaining!', 'error');
      }
      if (remSec === 0) {
        cleanupMockTimer();
        if (m.attempt.auto_submit_on_timeout) {
          toast('Time expired! Submitting Mock Test automatically...', 'info');
          submitMockTest(container, true);
        } else {
          m.timedOutLocked = true;
          toast('Time has expired! Answers are locked — click Submit Test now.', 'error');
          renderMockRunner(container);
        }
      }
    };
    tick();
    m.timerInterval = setInterval(tick, 1000);
  }

  function saveMockDraftLocal(m) {
    if (!m || !m.attempt || !m.attempt.id) return;
    try {
      sessionStorage.setItem('cuet_mock_draft_' + m.attempt.id, JSON.stringify(m.answers || {}));
    } catch (e) {}
  }

  function clearMockDraftLocal(attemptId) {
    if (!attemptId) return;
    try {
      sessionStorage.removeItem('cuet_mock_draft_' + attemptId);
    } catch (e) {}
  }

  function flushMockAnswers(m) {
    if (!m || !m.attempt || m.submitting || m.timedOutLocked) return Promise.resolve();
    const setEntries = m.pendingSet && Object.keys(m.pendingSet).length ? Object.assign({}, m.pendingSet) : null;
    const clearList = m.pendingClear && m.pendingClear.size ? Array.from(m.pendingClear) : null;
    if (!setEntries && !clearList) return Promise.resolve();

    m.pendingSet = {};
    m.pendingClear = new Set();
    return global.CUET_API.post(`/student/mock-tests/attempts/${m.attempt.id}/answers`, {
      set: setEntries || {},
      clear: clearList || []
    }).catch(() => {
      // Restore dirty entries if network temporarily blipped so next flush or submit carries them
      if (setEntries) m.pendingSet = Object.assign({}, setEntries, m.pendingSet);
      if (clearList) clearList.forEach((id) => m.pendingClear.add(id));
    });
  }

  function scheduleMockAnswerSync(m) {
    if (!m) return;
    saveMockDraftLocal(m);
    clearTimeout(m.syncTimer);
    m.syncTimer = setTimeout(() => {
      flushMockAnswers(m);
    }, 350);
  }

  function renderMockRunner(container) {
    const m = state.mock;
    if (!m || !m.questions.length) return renderMockTestsList(container);

    // Mount Mock Runner shell ONCE — all question switches and option clicks patch in place (< 1ms)!
    const answeredCountInit = Object.keys(m.answers).length;
    const unansweredCountInit = m.questions.length - answeredCountInit;

    container.innerHTML = `
      <div class="cuet-page-header">
        <div>
          <span class="cuet-badge cuet-badge-info">${esc(m.subject_name)}</span>
          <h1 class="cuet-page-title" style="margin-top:4px;">${esc(m.attempt.test_name)}</h1>
        </div>
        <div class="cuet-actions-row">
          ${m.attempt.is_timed ? `<div class="cuet-timer-pill" id="cuet-mock-timer">--:--</div>` : '<span class="cuet-badge cuet-badge-muted">Unlimited Time</span>'}
          <button type="button" class="cuet-btn cuet-btn-primary" id="mock-submit-top"><i class="fa-solid fa-paper-plane"></i> Submit Test</button>
        </div>
      </div>

      <div id="cuet-mock-timeout-banner" class="cuet-alert cuet-alert-danger ${m.timedOutLocked ? '' : 'hidden'}">
        <strong>Time Limit Expired:</strong> Answer modifications are locked. Please click Submit Test to view your results.
      </div>

      <div class="cuet-mock-layout">
        <div class="cuet-mcq-card" id="cuet-mock-q-slot"></div>

        <div class="cuet-card" id="cuet-mock-nav-card">
          <h3 style="font-size:0.95rem;margin-bottom:10px;">Question Navigator</h3>
          <div style="font-size:0.8rem;color:var(--cuet-text-muted);margin-bottom:10px;">
            Answered: <strong id="mock-ans-cnt">${answeredCountInit}</strong> &bull; Unanswered: <strong id="mock-unans-cnt">${unansweredCountInit}</strong>
          </div>
          <div class="cuet-palette-grid" id="cuet-mock-palette">
            ${m.questions.map((q, idx) => {
              const isAns = Boolean(m.answers[String(q.id)]);
              const isSkip = m.skippedSet.has(q.id) && !isAns;
              const cls = [
                'cuet-palette-btn',
                idx === m.currentIndex ? 'current' : '',
                isAns ? 'answered' : (isSkip ? 'skipped' : '')
              ].join(' ');
              return `<button type="button" class="${cls}" data-jump-idx="${idx}">${idx + 1}</button>`;
            }).join('')}
          </div>
          <button type="button" class="cuet-btn cuet-btn-sm cuet-btn-secondary ${unansweredCountInit > 0 ? '' : 'hidden'}" id="mock-next-unans" style="width:100%;margin-top:12px;">
            Review Unanswered (<span id="mock-unans-btn-cnt">${unansweredCountInit}</span>)
          </button>
        </div>
      </div>
    `;

    const qSlot = container.querySelector('#cuet-mock-q-slot');
    const paletteEl = container.querySelector('#cuet-mock-palette');
    const ansCntEl = container.querySelector('#mock-ans-cnt');
    const unansCntEl = container.querySelector('#mock-unans-cnt');
    const nextUnansBtn = container.querySelector('#mock-next-unans');
    const unansBtnCntEl = container.querySelector('#mock-unans-btn-cnt');
    const submitTopBtn = container.querySelector('#mock-submit-top');
    const timeoutBanner = container.querySelector('#cuet-mock-timeout-banner');

    if (m.attempt.is_timed && m.attempt.time_limit_minutes) {
      const endMs = new Date(m.attempt.started_at).getTime() + m.attempt.time_limit_minutes * 60000;
      const remSec = Math.max(0, Math.floor((endMs - Date.now()) / 1000));
      const el = document.getElementById('cuet-mock-timer');
      if (el) {
        el.textContent = `${String(Math.floor(remSec / 60)).padStart(2, '0')}:${String(remSec % 60).padStart(2, '0')}`;
        el.className = 'cuet-timer-pill ' + (remSec <= 60 ? 'critical' : remSec <= 300 ? 'warn' : '');
      }
    }

    const syncCounts = () => {
      const ansCnt = Object.keys(m.answers).length;
      const unansCnt = m.questions.length - ansCnt;
      if (ansCntEl) ansCntEl.textContent = String(ansCnt);
      if (unansCntEl) unansCntEl.textContent = String(unansCnt);
      if (unansBtnCntEl) unansBtnCntEl.textContent = String(unansCnt);
      if (nextUnansBtn) nextUnansBtn.classList.toggle('hidden', unansCnt <= 0);
    };

    const syncPaletteButton = (idx) => {
      const btn = paletteEl.querySelector(`[data-jump-idx="${idx}"]`);
      if (!btn) return;
      const q = m.questions[idx];
      const isAns = Boolean(m.answers[String(q.id)]);
      const isSkip = m.skippedSet.has(q.id) && !isAns;
      btn.className = [
        'cuet-palette-btn',
        idx === m.currentIndex ? 'current' : '',
        isAns ? 'answered' : (isSkip ? 'skipped' : '')
      ].filter(Boolean).join(' ');
    };

    const renderQuestionSlot = () => {
      const curQ = m.questions[m.currentIndex];
      const picked = m.answers[String(curQ.id)] || null;
      if (timeoutBanner) timeoutBanner.classList.toggle('hidden', !m.timedOutLocked);

      qSlot.innerHTML = `
        <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:10px;">
          <span class="cuet-badge cuet-badge-muted">Question ${m.currentIndex + 1} of ${m.questions.length}</span>
          <small style="color:var(--cuet-text-muted)">${esc(curQ.unit_name || '')}</small>
        </div>
        <div style="font-size:1.05rem;font-weight:600;line-height:1.55;">${esc(curQ.question_text)}</div>
        <div class="cuet-option-list">
          ${['A', 'B', 'C', 'D'].map((L) => {
            const text = curQ['option_' + L.toLowerCase()];
            return `
              <button type="button" class="cuet-option-btn ${picked === L ? 'selected' : ''}" data-mock-opt="${L}" ${m.timedOutLocked ? 'disabled' : ''}>
                <span class="cuet-option-letter">${L}</span>
                <span>${esc(text)}</span>
              </button>
            `;
          }).join('')}
        </div>

        <div class="cuet-actions-row" style="justify-content:space-between;margin-top:18px;">
          <div class="cuet-actions-row">
            <button type="button" class="cuet-btn cuet-btn-secondary" id="mock-prev" ${m.currentIndex === 0 ? 'disabled' : ''}><i class="fa-solid fa-arrow-left"></i> Previous</button>
            <button type="button" class="cuet-btn cuet-btn-warning" id="mock-skip" ${m.timedOutLocked ? 'disabled' : ''}>Skip Question</button>
            <button type="button" class="cuet-btn cuet-btn-ghost ${picked && !m.timedOutLocked ? '' : 'hidden'}" id="mock-clear">Clear Choice</button>
          </div>
          <button type="button" class="cuet-btn cuet-btn-primary" id="mock-next" ${m.currentIndex >= m.questions.length - 1 ? 'disabled' : ''}>Next <i class="fa-solid fa-arrow-right"></i></button>
        </div>
      `;
    };

    const goToQuestion = (nextIdx) => {
      if (nextIdx === m.currentIndex || nextIdx < 0 || nextIdx >= m.questions.length) return;
      const oldIdx = m.currentIndex;
      m.currentIndex = nextIdx;
      syncPaletteButton(oldIdx);
      syncPaletteButton(nextIdx);
      renderQuestionSlot();
    };

    // Ultra-fast delegated click handlers (never rebuild palette grid on option click!)
    qSlot.addEventListener('click', (e) => {
      const optBtn = e.target.closest('[data-mock-opt]');
      if (optBtn) {
        if (m.timedOutLocked || m.submitting) return;
        const curQ = m.questions[m.currentIndex];
        const opt = optBtn.getAttribute('data-mock-opt');
        const qKey = String(curQ.id);
        if (m.answers[qKey] === opt) return;

        m.answers[qKey] = opt;
        m.skippedSet.delete(curQ.id);
        m.pendingClear.delete(qKey);
        m.pendingSet[qKey] = opt;

        // Instant in-place DOM update (< 0.5ms)
        qSlot.querySelectorAll('[data-mock-opt]').forEach((b) => {
          b.classList.toggle('selected', b.getAttribute('data-mock-opt') === opt);
        });
        const clrBtn = qSlot.querySelector('#mock-clear');
        if (clrBtn) clrBtn.classList.remove('hidden');
        syncPaletteButton(m.currentIndex);
        syncCounts();
        scheduleMockAnswerSync(m);
        return;
      }

      if (e.target.closest('#mock-clear')) {
        if (m.timedOutLocked || m.submitting) return;
        const curQ = m.questions[m.currentIndex];
        const qKey = String(curQ.id);
        delete m.answers[qKey];
        delete m.pendingSet[qKey];
        m.pendingClear.add(qKey);

        qSlot.querySelectorAll('[data-mock-opt]').forEach((b) => b.classList.remove('selected'));
        const clrBtn = qSlot.querySelector('#mock-clear');
        if (clrBtn) clrBtn.classList.add('hidden');
        syncPaletteButton(m.currentIndex);
        syncCounts();
        scheduleMockAnswerSync(m);
        return;
      }

      if (e.target.closest('#mock-prev')) {
        goToQuestion(m.currentIndex - 1);
        return;
      }
      if (e.target.closest('#mock-next')) {
        goToQuestion(m.currentIndex + 1);
        return;
      }
      if (e.target.closest('#mock-skip')) {
        if (m.timedOutLocked) return;
        const curQ = m.questions[m.currentIndex];
        m.skippedSet.add(curQ.id);
        syncPaletteButton(m.currentIndex);
        if (m.currentIndex < m.questions.length - 1) goToQuestion(m.currentIndex + 1);
      }
    });

    paletteEl.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-jump-idx]');
      if (!btn) return;
      goToQuestion(Number(btn.getAttribute('data-jump-idx')));
    });

    if (nextUnansBtn) {
      nextUnansBtn.addEventListener('click', () => {
        const unansweredIndices = m.questions
          .map((q, idx) => (!m.answers[String(q.id)] ? idx : -1))
          .filter((i) => i >= 0);
        if (!unansweredIndices.length) return;
        const nextUn = unansweredIndices.find((i) => i > m.currentIndex);
        goToQuestion(nextUn !== undefined ? nextUn : unansweredIndices[0]);
      });
    }

    submitTopBtn.addEventListener('click', () => {
      if (m.submitting) return;
      const unansweredCount = m.questions.length - Object.keys(m.answers).length;
      const msg = unansweredCount > 0
        ? `You still have ${unansweredCount} unanswered question(s). Submit Mock Test now?`
        : 'Submit Mock Test and view your results?';
      if (confirm(msg)) submitMockTest(container, m.timedOutLocked);
    });

    // Flush pending answers if student switches app/tab on mobile or desktop
    m.visHandler = () => {
      if (document.visibilityState === 'hidden') flushMockAnswers(m);
    };
    document.addEventListener('visibilitychange', m.visHandler);

    renderQuestionSlot();
  }

  async function submitMockTest(container, timedOut) {
    const m = state.mock;
    if (!m || m.submitting) return;
    m.submitting = true;
    const submitBtn = container.querySelector('#mock-submit-top');
    const origBtnHtml = submitBtn ? submitBtn.innerHTML : '';
    if (submitBtn) {
      submitBtn.disabled = true;
      submitBtn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Calculating Score...';
    }
    cleanupMockTimer();
    try {
      const res = await global.CUET_API.post(`/student/mock-tests/attempts/${m.attempt.id}/submit`, {
        answers_map: m.answers,
        timed_out: Boolean(timedOut)
      });
      clearMockDraftLocal(m.attempt.id);
      state.mock = null;
      renderMockResultReview(container, res);
    } catch (err) {
      m.submitting = false;
      if (submitBtn) {
        submitBtn.disabled = false;
        submitBtn.innerHTML = origBtnHtml;
      }
      toast(err.message, 'error');
    }
  }

  async function renderMockReviewFromServer(container, attemptId) {
    global.CUET_UI.setLoadingBar(true);
    try {
      const res = await global.CUET_API.get(`/student/mock-tests/attempts/${attemptId}/review`);
      renderMockResultReview(container, res);
    } catch (err) {
      container.innerHTML = `<div class="cuet-alert cuet-alert-danger">${esc(err.message)}</div>`;
    } finally {
      global.CUET_UI.setLoadingBar(false);
    }
  }

  function renderMockResultReview(container, data) {
    const att = data.attempt || {};
    const review = data.review || [];
    const posPerQ = fmtMarks(att.marks_per_correct != null ? att.marks_per_correct : 1);
    const negPerQ = fmtMarks(att.negative_marks_per_wrong != null ? att.negative_marks_per_wrong : 0);
    const posEarned = fmtMarks(att.positive_marks_earned != null ? att.positive_marks_earned : (att.correct_count || 0) * posPerQ);
    const negDeducted = fmtMarks(att.negative_marks_deducted != null ? att.negative_marks_deducted : (att.wrong_count || 0) * negPerQ);
    const maxMarks = fmtMarks(att.total_possible_marks || (att.total_questions || 0) * posPerQ);
    const finalScore = fmtMarks(att.score);

    container.innerHTML = `
      <div class="cuet-page-header">
        <div>
          <button type="button" class="cuet-btn cuet-btn-sm cuet-btn-secondary" id="rev-back-mt" style="margin-bottom:8px;"><i class="fa-solid fa-arrow-left"></i> Back to Mock Tests</button>
          <h1 class="cuet-page-title">Mock Test Results: ${esc(att.test_name)}</h1>
          <p class="cuet-page-sub">Submitted: ${esc(formatDate(att.submitted_at))} ${att.timed_out ? '(Auto-submitted / Timed out)' : ''}</p>
        </div>
      </div>

      <div class="cuet-kpi-grid">
        <div class="cuet-kpi-card"><div><div class="cuet-kpi-label">Final Score</div><div class="cuet-kpi-val" style="color:var(--cuet-primary)">${finalScore} / ${maxMarks}</div></div></div>
        <div class="cuet-kpi-card"><div><div class="cuet-kpi-label">Correct Answers</div><div class="cuet-kpi-val" style="color:var(--cuet-success)">${att.correct_count}</div><small style="color:var(--cuet-success)">+${posEarned} marks</small></div></div>
        <div class="cuet-kpi-card"><div><div class="cuet-kpi-label">Wrong Answers</div><div class="cuet-kpi-val" style="color:var(--cuet-danger)">${att.wrong_count}</div><small style="color:var(--cuet-danger)">-${negDeducted} marks</small></div></div>
        <div class="cuet-kpi-card"><div><div class="cuet-kpi-label">Unanswered</div><div class="cuet-kpi-val">${att.unanswered_count}</div><small style="color:var(--cuet-text-muted)">0 marks</small></div></div>
        <div class="cuet-kpi-card"><div><div class="cuet-kpi-label">Positive Marks</div><div class="cuet-kpi-val" style="color:var(--cuet-success)">+${posEarned}</div><small style="color:var(--cuet-text-muted)">+${posPerQ} per correct</small></div></div>
        <div class="cuet-kpi-card"><div><div class="cuet-kpi-label">Negative Marks</div><div class="cuet-kpi-val" style="color:var(--cuet-danger)">-${negDeducted}</div><small style="color:var(--cuet-text-muted)">-${negPerQ} per wrong</small></div></div>
        <div class="cuet-kpi-card"><div><div class="cuet-kpi-label">Accuracy</div><div class="cuet-kpi-val">${att.accuracy}%</div></div></div>
      </div>

      <div class="cuet-alert cuet-alert-info">
        <strong>Score Calculation:</strong> (${att.correct_count} &times; ${posPerQ}) &minus; (${att.wrong_count} &times; ${negPerQ}) + (${att.unanswered_count} &times; 0) = <strong>${finalScore}</strong> out of ${maxMarks}
      </div>

      <div class="cuet-card">
        <div class="cuet-card-header"><h2 class="cuet-card-title">Detailed Question Review</h2></div>
        <div style="display:flex;flex-direction:column;gap:14px;">
          ${review.map((r) => {
            const qMarks = fmtMarks(r.marks_awarded != null ? r.marks_awarded : (r.status === 'correct' ? posPerQ : r.status === 'wrong' ? -negPerQ : 0));
            const markLabel = r.status === 'correct'
              ? `Correct (+${qMarks})`
              : r.status === 'wrong'
                ? `Wrong (${qMarks})`
                : 'Unanswered (0)';
            return `
            <div style="padding:14px;border:1px solid var(--cuet-border);border-radius:12px;background:var(--cuet-surface-alt);">
              <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:6px;">
                <strong>Q${r.index}. ${esc(r.unit_name || '')}</strong>
                <span class="cuet-badge ${r.status === 'correct' ? 'cuet-badge-success' : r.status === 'wrong' ? 'cuet-badge-danger' : 'cuet-badge-muted'}">
                  ${markLabel}
                </span>
              </div>
              <div style="font-weight:600;margin-bottom:8px;">${esc(r.question_text)}</div>
              <div style="font-size:0.85rem;display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:6px;margin-bottom:8px;">
                ${['A', 'B', 'C', 'D'].map((L) => {
                  const isCorr = L === r.correct_option;
                  const isPicked = L === r.student_answer;
                  return `<div style="padding:6px 9px;border-radius:8px;border:1px solid ${isCorr ? 'var(--cuet-success)' : isPicked ? 'var(--cuet-danger)' : 'var(--cuet-border)'};background:${isCorr ? 'var(--cuet-success-soft)' : isPicked ? 'var(--cuet-danger-soft)' : 'var(--cuet-surface)'};">
                    <strong>${L})</strong> ${esc(r['option_' + L.toLowerCase()])} ${isCorr ? '(Correct)' : isPicked ? '(Your Answer)' : ''}
                  </div>`;
                }).join('')}
              </div>
              ${r.quick_note ? `<div class="cuet-quick-note-box" style="margin-top:8px;"><strong>Quick Note:</strong> ${esc(r.quick_note)}</div>` : ''}
            </div>
          `; }).join('')}
        </div>
      </div>
    `;
    container.querySelector('#rev-back-mt').addEventListener('click', () => renderMockTestsList(container));
  }

  // =========================================================================
  // 6. MY PROGRESS REPORT
  // =========================================================================
  async function renderProgressReport(container, isStillHere) {
    try {
      await global.CUET_API.swrMany(['/student/progress-report'], ([data]) => {
      const t = data.totals || {};

      container.innerHTML = `
        <div class="cuet-page-header">
          <div>
            <h1 class="cuet-page-title">My Progress Report</h1>
            <p class="cuet-page-sub">Your personal CUET subject mastery, practice sessions, mock test scores &amp; learning activity.</p>
          </div>
        </div>

        <div class="cuet-kpi-grid">
          <div class="cuet-kpi-card"><div><div class="cuet-kpi-label">Total MCQ Attempts</div><div class="cuet-kpi-val">${t.total_mcq_attempts || 0}</div></div></div>
          <div class="cuet-kpi-card"><div><div class="cuet-kpi-label">Correct Answers</div><div class="cuet-kpi-val" style="color:var(--cuet-success)">${t.correct_mcq_attempts || 0}</div></div></div>
          <div class="cuet-kpi-card"><div><div class="cuet-kpi-label">Wrong Answers</div><div class="cuet-kpi-val" style="color:var(--cuet-danger)">${t.wrong_mcq_attempts || 0}</div></div></div>
          <div class="cuet-kpi-card"><div><div class="cuet-kpi-label">Overall Accuracy</div><div class="cuet-kpi-val">${t.accuracy_percentage || 0}%</div></div></div>
          <div class="cuet-kpi-card"><div><div class="cuet-kpi-label">Mastered Questions</div><div class="cuet-kpi-val" style="color:var(--cuet-primary)">${t.mastered_questions || 0}</div></div></div>
        </div>

        <div class="cuet-card">
          <div class="cuet-card-header"><h2 class="cuet-card-title">Unit Completion Status</h2></div>
          <div class="cuet-table-wrap">
            <table class="cuet-table">
              <thead><tr><th>Subject</th><th>Unit</th><th>Mastered / Active MCQs</th><th>Attempts</th><th>Status</th></tr></thead>
              <tbody>
                ${(data.units || []).map((u) => `
                  <tr>
                    <td><strong>${esc(u.subject_name)}</strong></td>
                    <td>Unit ${u.unit_number}: ${esc(u.name)}</td>
                    <td>
                      <div style="display:flex;align-items:center;gap:10px;">
                        <span>${u.mastered_questions}/${u.total_questions}</span>
                        <div class="cuet-progress-track" style="max-width:120px;"><div class="cuet-progress-fill" style="width:${u.progress_percentage}%"></div></div>
                      </div>
                    </td>
                    <td>${u.correct_attempts}/${u.attempts}</td>
                    <td><span class="cuet-badge ${u.is_completed ? 'cuet-badge-success' : 'cuet-badge-warning'}">${u.is_completed ? 'Completed' : 'Pending'}</span></td>
                  </tr>
                `).join('') || '<tr><td colspan="5" style="text-align:center;">No units assigned yet.</td></tr>'}
              </tbody>
            </table>
          </div>
        </div>

        <div class="cuet-grid-2">
          <div class="cuet-card">
            <div class="cuet-card-header"><h2 class="cuet-card-title">Mock Test History</h2></div>
            <div class="cuet-table-wrap">
              <table class="cuet-table">
                <thead><tr><th>Test</th><th>Subject</th><th>Score</th><th>Accuracy</th><th>Action</th></tr></thead>
                <tbody>
                  ${(data.mockHistory || []).map((m) => `
                    <tr>
                      <td><strong>${esc(m.test_name)}</strong></td>
                      <td>${esc(m.subject_name || '')}</td>
                      <td>${fmtMarks(m.score)}/${fmtMarks(m.total_possible_marks || m.total_questions)}</td>
                      <td>${m.accuracy}%</td>
                      <td><button type="button" class="cuet-btn cuet-btn-sm cuet-btn-secondary" data-pr-rev="${m.id}">Review</button></td>
                    </tr>
                  `).join('') || '<tr><td colspan="5" style="text-align:center;">No mock tests taken yet.</td></tr>'}
                </tbody>
              </table>
            </div>
          </div>

          <div class="cuet-card">
            <div class="cuet-card-header"><h2 class="cuet-card-title">Recent Learning Activity</h2></div>
            <div class="cuet-table-wrap">
              <table class="cuet-table">
                <thead><tr><th>Activity</th><th>Context</th><th>Time</th></tr></thead>
                <tbody>
                  ${(data.activityHistory || []).slice(0, 20).map((a) => `
                    <tr>
                      <td><span class="cuet-badge cuet-badge-info">${esc(a.activity_type)}</span></td>
                      <td>${esc(a.subject_name || '')}${a.unit_name ? ' / ' + esc(a.unit_name) : ''}</td>
                      <td><small>${esc(formatDate(a.created_at))}</small></td>
                    </tr>
                  `).join('') || '<tr><td colspan="3" style="text-align:center;">No recent learning logs.</td></tr>'}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      `;

      container.querySelectorAll('[data-pr-rev]').forEach((b) => {
        b.addEventListener('click', () => renderMockReviewFromServer(container, Number(b.getAttribute('data-pr-rev'))));
      });
      }, isStillHere);
    } catch (err) {
      container.innerHTML = `<div class="cuet-alert cuet-alert-danger">${esc(err.message)}</div>`;
    }
  }

  // =========================================================================
  // 7. STUDENT PROFILE & PASSWORD CHANGE
  // =========================================================================
  function renderProfile(container, user) {
    container.innerHTML = `
      <div class="cuet-page-header">
        <div>
          <h1 class="cuet-page-title">My Profile &amp; Security</h1>
          <p class="cuet-page-sub">You can update your Full Name, Phone Number, Email, and Password. Username, Student ID, Assigned Subjects &amp; Status are Admin-controlled.</p>
        </div>
      </div>

      <div class="cuet-grid-2">
        <div class="cuet-card">
          <div class="cuet-card-header"><h2 class="cuet-card-title">Personal Details</h2></div>
          <form id="stud-prof-form" class="cuet-form">
            <div class="cuet-grid-2">
              <div class="cuet-field"><label>Username (Admin-controlled)</label><input class="cuet-input" value="@${esc(user.username)}" disabled /></div>
              <div class="cuet-field"><label>Student ID (Admin-controlled)</label><input class="cuet-input" value="${esc(user.student_id_number || '—')}" disabled /></div>
            </div>
            <div class="cuet-field"><label>Full Name *</label><input class="cuet-input" name="full_name" required value="${esc(user.full_name)}" /></div>
            <div class="cuet-field"><label>Phone Number *</label><input class="cuet-input" name="phone" required value="${esc(user.phone || '')}" /></div>
            <div class="cuet-field"><label>Email (Optional)</label><input class="cuet-input" type="email" name="email" value="${esc(user.email || '')}" /></div>
            <button type="submit" class="cuet-btn cuet-btn-primary">Save Profile</button>
          </form>
        </div>

        <div class="cuet-card">
          <div class="cuet-card-header"><h2 class="cuet-card-title">Change Password</h2></div>
          <form id="stud-pw-form" class="cuet-form">
            <div class="cuet-field"><label>Current Password *</label><input class="cuet-input" type="password" name="current_password" required /></div>
            <div class="cuet-field"><label>New Password (min 6 characters) *</label><input class="cuet-input" type="password" name="new_password" minlength="6" required /></div>
            <div class="cuet-field"><label>Confirm New Password *</label><input class="cuet-input" type="password" name="confirm_password" minlength="6" required /></div>
            <button type="submit" class="cuet-btn cuet-btn-accent">Update Password</button>
          </form>
        </div>
      </div>
    `;

    container.querySelector('#stud-prof-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const body = Object.fromEntries(new FormData(e.target).entries());
      try {
        const res = await global.CUET_API.put('/profile', body);
        user.full_name = res.user.full_name;
        user.phone = res.user.phone;
        user.email = res.user.email;
        global.CUET_APP.refreshUserHeader();
        toast('Profile updated successfully.', 'success');
      } catch (err) { toast(err.message, 'error'); }
    });

    container.querySelector('#stud-pw-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      if (fd.get('new_password') !== fd.get('confirm_password')) {
        return toast('New password and confirmation do not match.', 'error');
      }
      try {
        await global.CUET_API.post('/auth/change-password', {
          current_password: fd.get('current_password'),
          new_password: fd.get('new_password')
        });
        e.target.reset();
        toast('Password changed successfully.', 'success');
      } catch (err) { toast(err.message, 'error'); }
    });
  }

  global.CUET_STUDENT = { renderStudentView };
})(window);
