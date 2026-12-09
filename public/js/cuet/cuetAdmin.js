/**
 * CUET Learning Platform — Admin Overview & 10-Section Admin Panel
 */
(function (global) {
  const { esc, toast, openModal, closeModal, formatDate, fileToBase64 } = global.CUET_UI;

  const state = {
    subjectsCache: [],
    unitsCache: [],
    studentsCache: [],
    selectedSubjectForUnits: null,
    mcqPage: 1,
    excelPreviewData: null,
    excelSelectedFile: null,
    reportsFilter: {
      student_id: '',
      subject_id: '',
      unit_id: '',
      date_from: '',
      date_to: '',
      activity_type: ''
    },
    logsTab: 'student'
  };

  function renderAdminView(container, route, user, params, isStillHere) {
    switch (route) {
      case 'overview':
        return renderOverview(container, user, false, isStillHere);
      case 'dashboard':
        return renderOverview(container, user, true, isStillHere);
      case 'students':
        return renderStudents(container, user, isStillHere);
      case 'admin-users':
        return renderAdminUsers(container, user, isStillHere);
      case 'subjects':
        return renderSubjectsAndUnits(container, isStillHere);
      case 'mcqs':
        return renderMcqManager(container, {}, isStillHere);
      case 'excel-upload':
        return renderExcelUpload(container, isStillHere);
      case 'notes':
        return renderNotesManager(container, isStillHere);
      case 'mock-tests':
        return renderMockTestsManager(container, isStillHere);
      case 'performance':
      case 'reports':
        return renderReportsAndReset(container, isStillHere);
      case 'logs':
        return renderLogs(container, isStillHere);
      default:
        return renderOverview(container, user, false, isStillHere);
    }
  }

  // =========================================================================
  // 1. OVERVIEW DASHBOARD (10 real DB metrics + Open Admin Panel + Quick Links)
  // =========================================================================
  async function renderOverview(container, user, insidePanel, isStillHere) {
    try {
      await global.CUET_API.swrMany(['/admin/overview'], ([data]) => {
      const s = data.stats || {};
      const maxAttempts = Math.max(1, ...(data.subjectPerformance || []).map((x) => Number(x.practice_attempts || 0)));

      container.innerHTML = `
        <div class="cuet-hero-banner">
          <div>
            <div style="font-size:0.78rem;letter-spacing:0.08em;text-transform:uppercase;opacity:0.85;font-weight:700;">CUET Admin Workspace</div>
            <h1 style="font-size:1.6rem;margin-top:4px;">${insidePanel ? 'Admin Control Dashboard' : 'CUET Learning Platform Overview'}</h1>
            <p style="margin:6px 0 0;opacity:0.9;font-size:0.92rem;">Welcome, ${esc(user.full_name || user.username)} (${user.isMainAdmin ? 'Main Application Admin' : 'CUET Admin'})</p>
          </div>
          <div class="cuet-actions-row">
            ${!insidePanel ? `<button type="button" class="cuet-btn" style="background:#ffffff;color:#0f766e;" data-nav="students"><i class="fa-solid fa-sliders"></i> Open Admin Panel</button>` : ''}
            <button type="button" class="cuet-btn" style="background:rgba(255,255,255,0.16);color:#fff;border-color:rgba(255,255,255,0.28);" data-nav="excel-upload"><i class="fa-solid fa-file-excel"></i> Excel MCQ Upload</button>
            <button type="button" class="cuet-btn" style="background:rgba(255,255,255,0.16);color:#fff;border-color:rgba(255,255,255,0.28);" data-nav="reports"><i class="fa-solid fa-chart-column"></i> Reports &amp; Export</button>
          </div>
        </div>

        <div class="cuet-kpi-grid">
          <div class="cuet-kpi-card"><div><div class="cuet-kpi-label">Total Students</div><div class="cuet-kpi-val">${s.total_students || 0}</div></div><div class="cuet-kpi-icon"><i class="fa-solid fa-users"></i></div></div>
          <div class="cuet-kpi-card"><div><div class="cuet-kpi-label">Active Students</div><div class="cuet-kpi-val" style="color:var(--cuet-success)">${s.active_students || 0}</div></div><div class="cuet-kpi-icon" style="background:var(--cuet-success-soft);color:var(--cuet-success);"><i class="fa-solid fa-user-check"></i></div></div>
          <div class="cuet-kpi-card"><div><div class="cuet-kpi-label">Inactive Students</div><div class="cuet-kpi-val" style="color:var(--cuet-warning)">${s.inactive_students || 0}</div></div><div class="cuet-kpi-icon" style="background:var(--cuet-warning-soft);color:var(--cuet-warning);"><i class="fa-solid fa-user-slash"></i></div></div>
          <div class="cuet-kpi-card"><div><div class="cuet-kpi-label">Total Subjects</div><div class="cuet-kpi-val">${s.total_subjects || 0}</div></div><div class="cuet-kpi-icon"><i class="fa-solid fa-book"></i></div></div>
          <div class="cuet-kpi-card"><div><div class="cuet-kpi-label">Total Units</div><div class="cuet-kpi-val">${s.total_units || 0}</div></div><div class="cuet-kpi-icon"><i class="fa-solid fa-layer-group"></i></div></div>
          <div class="cuet-kpi-card"><div><div class="cuet-kpi-label">Total MCQ Questions</div><div class="cuet-kpi-val">${s.total_questions || 0}</div></div><div class="cuet-kpi-icon" style="background:var(--cuet-accent-soft);color:var(--cuet-accent);"><i class="fa-solid fa-circle-question"></i></div></div>
          <div class="cuet-kpi-card"><div><div class="cuet-kpi-label">Mock Tests Attended</div><div class="cuet-kpi-val">${s.total_mock_tests_attended || 0}</div></div><div class="cuet-kpi-icon" style="background:var(--cuet-accent-soft);color:var(--cuet-accent);"><i class="fa-solid fa-stopwatch"></i></div></div>
          <div class="cuet-kpi-card"><div><div class="cuet-kpi-label">Study Notes</div><div class="cuet-kpi-val">${s.total_notes || 0}</div></div><div class="cuet-kpi-icon"><i class="fa-solid fa-file-lines"></i></div></div>
        </div>

        <div class="cuet-card">
          <div class="cuet-card-header"><h2 class="cuet-card-title">Quick Management Navigation</h2></div>
          <div class="cuet-actions-row">
            <button type="button" class="cuet-btn cuet-btn-secondary" data-nav="students"><i class="fa-solid fa-user-plus"></i> Manage Students</button>
            ${user.isMainAdmin ? `<button type="button" class="cuet-btn cuet-btn-secondary" data-nav="admin-users"><i class="fa-solid fa-user-shield"></i> Add Admin User</button>` : ''}
            <button type="button" class="cuet-btn cuet-btn-secondary" data-nav="subjects"><i class="fa-solid fa-sitemap"></i> Subjects &amp; Units</button>
            <button type="button" class="cuet-btn cuet-btn-secondary" data-nav="mcqs"><i class="fa-solid fa-list-check"></i> Add MCQs</button>
            <button type="button" class="cuet-btn cuet-btn-secondary" data-nav="excel-upload"><i class="fa-solid fa-upload"></i> Upload Excel</button>
            <button type="button" class="cuet-btn cuet-btn-secondary" data-nav="notes"><i class="fa-solid fa-book-open"></i> Manage Notes</button>
            <button type="button" class="cuet-btn cuet-btn-secondary" data-nav="mock-tests"><i class="fa-solid fa-clipboard-check"></i> Mock Tests</button>
            <button type="button" class="cuet-btn cuet-btn-secondary" data-nav="logs"><i class="fa-solid fa-clock-rotate-left"></i> Activity &amp; Audit Logs</button>
          </div>
        </div>

        <div class="cuet-card">
          <div class="cuet-card-header"><h2 class="cuet-card-title">Subject-wise Performance</h2></div>
          <div style="display:flex;flex-direction:column;gap:14px;">
            ${(data.subjectPerformance || []).map((sp) => {
              const pAcc = sp.practice_attempts > 0 ? ((sp.practice_correct / sp.practice_attempts) * 100).toFixed(1) : '0.0';
              const barW = Math.round(((sp.practice_attempts || 0) / maxAttempts) * 100);
              return `
                <div style="padding:12px;border:1px solid var(--cuet-border);border-radius:12px;">
                  <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:6px;">
                    <strong>${esc(sp.name)} ${sp.is_enabled ? '' : '<span class="cuet-badge cuet-badge-warning">Locked</span>'}</strong>
                    <span class="cuet-badge cuet-badge-info">${sp.units_count} Units &bull; ${sp.questions_count} MCQs</span>
                  </div>
                  <div class="cuet-progress-track" style="margin-bottom:6px;"><div class="cuet-progress-fill" style="width:${barW}%"></div></div>
                  <div style="font-size:0.8rem;color:var(--cuet-text-muted);display:flex;justify-content:space-between;flex-wrap:wrap;gap:6px;">
                    <span>Practice Attempts: <strong>${sp.practice_attempts}</strong> (${pAcc}% accuracy)</span>
                    <span>Mock Attempts: <strong>${sp.mock_attempts}</strong> (Avg ${sp.avg_mock_accuracy}%)</span>
                  </div>
                </div>`;
            }).join('') || '<p style="color:var(--cuet-text-muted)">No subjects found.</p>'}
          </div>
        </div>

        <div class="cuet-card">
          <div class="cuet-card-header">
            <h2 class="cuet-card-title">Student Performance Overview</h2>
            <button type="button" class="cuet-btn cuet-btn-sm cuet-btn-secondary" data-nav="reports">Full Performance Reports</button>
          </div>
          <div class="cuet-table-wrap">
            <table class="cuet-table">
              <thead><tr><th>Student</th><th>Admission ID</th><th>Status</th><th>Practice Attempts</th><th>Practice Accuracy</th><th>Mock Tests</th><th>Avg Mock %</th></tr></thead>
              <tbody>
                ${(data.studentPerformanceOverview || []).map((st) => `
                  <tr>
                    <td><strong>${esc(st.full_name)}</strong><br><small style="color:var(--cuet-text-muted)">@${esc(st.username)}</small></td>
                    <td>${esc(st.student_id_number || '—')}</td>
                    <td><span class="cuet-badge ${st.status === 'active' ? 'cuet-badge-success' : 'cuet-badge-danger'}">${esc(st.status)}</span></td>
                    <td>${st.practice_attempts}</td>
                    <td>${st.practice_accuracy}%</td>
                    <td>${st.mock_tests_taken}</td>
                    <td>${st.avg_mock_accuracy}%</td>
                  </tr>
                `).join('') || '<tr><td colspan="7" style="text-align:center;color:var(--cuet-text-muted)">No students registered yet.</td></tr>'}
              </tbody>
            </table>
          </div>
        </div>
      `;

      container.querySelectorAll('[data-nav]').forEach((btn) => {
        btn.addEventListener('click', () => global.CUET_APP.navigate(btn.getAttribute('data-nav')));
      });
      }, isStillHere);
    } catch (err) {
      container.innerHTML = `<div class="cuet-alert cuet-alert-danger">${esc(err.message)}</div>`;
    }
  }

  // =========================================================================
  // 2. STUDENT MANAGEMENT (+ CUET Admin Accounts if Main App Admin)
  // =========================================================================
  async function renderStudents(container, user, isStillHere) {
    try {
      const paths = user.isMainAdmin
        ? ['/admin/students', '/admin/subjects', '/admin/cuet-admins']
        : ['/admin/students', '/admin/subjects'];
      await global.CUET_API.swrMany(paths, ([studRes, subjRes, adminsRes]) => {
      state.studentsCache = studRes.students || [];
      state.subjectsCache = subjRes.subjects || [];
      const cuetAdmins = (adminsRes && adminsRes.admins) || [];

      const draw = (filterText = '', filterStatus = '') => {
        const filtered = state.studentsCache.filter((st) => {
          const matchStatus = !filterStatus || st.status === filterStatus;
          const q = filterText.toLowerCase();
          const matchQ = !q || (st.full_name + ' ' + st.username + ' ' + (st.student_id_number || '') + ' ' + (st.phone || '')).toLowerCase().includes(q);
          return matchStatus && matchQ;
        });

        container.innerHTML = `
          <div class="cuet-page-header">
            <div>
              <h1 class="cuet-page-title">Student Management</h1>
              <p class="cuet-page-sub">Admin-controlled CUET student accounts, subject assignments &amp; credential resets.</p>
            </div>
            <div class="cuet-actions-row">
              ${user.isMainAdmin ? `<button type="button" class="cuet-btn cuet-btn-secondary" id="btn-manage-cuet-admins"><i class="fa-solid fa-user-shield"></i> CUET Admins (${cuetAdmins.length})</button>` : ''}
              <button type="button" class="cuet-btn cuet-btn-primary" id="btn-add-student"><i class="fa-solid fa-user-plus"></i> Add Student</button>
            </div>
          </div>

          <div class="cuet-card">
            <div class="cuet-actions-row" style="margin-bottom:14px;">
              <input type="search" id="stud-search" class="cuet-input" style="max-width:300px;" placeholder="Search name, username, ID, phone..." value="${esc(filterText)}" />
              <select id="stud-status-filter" class="cuet-select" style="max-width:180px;">
                <option value="">All Status</option>
                <option value="active" ${filterStatus === 'active' ? 'selected' : ''}>Active</option>
                <option value="inactive" ${filterStatus === 'inactive' ? 'selected' : ''}>Inactive</option>
              </select>
            </div>

            <div class="cuet-table-wrap">
              <table class="cuet-table">
                <thead>
                  <tr>
                    <th>Full Name</th>
                    <th>Username</th>
                    <th>Admission ID</th>
                    <th>Phone / Email</th>
                    <th>Assigned Subjects</th>
                    <th>Status</th>
                    <th>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  ${filtered.map((st) => `
                    <tr>
                      <td><strong>${esc(st.full_name)}</strong></td>
                      <td><code>@${esc(st.username)}</code></td>
                      <td>${esc(st.student_id_number || '—')}</td>
                      <td>${esc(st.phone || '—')}${st.email ? '<br><small style="color:var(--cuet-text-muted)">' + esc(st.email) + '</small>' : ''}</td>
                      <td>${st.assign_all_subjects
                        ? '<span class="cuet-badge cuet-badge-info">All Subjects</span>'
                        : ((st.assigned_subjects || []).map((x) => `<span class="cuet-badge cuet-badge-muted" style="margin:2px;">${esc(x.name)}</span>`).join('') || 'None')}</td>
                      <td><span class="cuet-badge ${st.status === 'active' ? 'cuet-badge-success' : 'cuet-badge-danger'}">${esc(st.status)}</span></td>
                      <td>
                        <div class="cuet-actions-row">
                          <button type="button" class="cuet-btn cuet-btn-sm cuet-btn-secondary" data-edit-stud="${st.id}" title="Edit"><i class="fa-solid fa-pen"></i></button>
                          <button type="button" class="cuet-btn cuet-btn-sm cuet-btn-secondary" data-pw-stud="${st.id}" title="Reset Password"><i class="fa-solid fa-key"></i></button>
                          <button type="button" class="cuet-btn cuet-btn-sm ${st.status === 'active' ? 'cuet-btn-warning' : 'cuet-btn-primary'}" data-toggle-stud="${st.id}">${st.status === 'active' ? 'Deactivate' : 'Activate'}</button>
                          <button type="button" class="cuet-btn cuet-btn-sm cuet-btn-danger" data-del-stud="${st.id}" title="Delete"><i class="fa-solid fa-trash"></i></button>
                        </div>
                      </td>
                    </tr>
                  `).join('') || '<tr><td colspan="7" style="text-align:center;color:var(--cuet-text-muted)">No students matched.</td></tr>'}
                </tbody>
              </table>
            </div>
          </div>
        `;

        const sInput = container.querySelector('#stud-search');
        const stSelect = container.querySelector('#stud-status-filter');
        let studSearchTimer = null;
        sInput.addEventListener('input', () => {
          const val = sInput.value;
          const pos = sInput.selectionStart;
          clearTimeout(studSearchTimer);
          studSearchTimer = setTimeout(() => {
            draw(val, stSelect.value);
            const nextIn = container.querySelector('#stud-search');
            if (nextIn) {
              nextIn.focus();
              try { nextIn.setSelectionRange(pos, pos); } catch (e) {}
            }
          }, 140);
        });
        stSelect.addEventListener('change', () => draw(sInput.value, stSelect.value));

        container.querySelector('#btn-add-student').addEventListener('click', () => openStudentModal(null, () => renderStudents(container, user)));
        if (user.isMainAdmin && container.querySelector('#btn-manage-cuet-admins')) {
          container.querySelector('#btn-manage-cuet-admins').addEventListener('click', () => global.CUET_APP.navigate('admin-users'));
        }

        container.querySelectorAll('[data-edit-stud]').forEach((b) => {
          b.addEventListener('click', () => {
            const stud = state.studentsCache.find((x) => x.id === Number(b.getAttribute('data-edit-stud')));
            openStudentModal(stud, () => renderStudents(container, user));
          });
        });
        container.querySelectorAll('[data-pw-stud]').forEach((b) => {
          b.addEventListener('click', () => {
            const stud = state.studentsCache.find((x) => x.id === Number(b.getAttribute('data-pw-stud')));
            openResetPasswordModal(stud);
          });
        });
        container.querySelectorAll('[data-toggle-stud]').forEach((b) => {
          b.addEventListener('click', async () => {
            const stud = state.studentsCache.find((x) => x.id === Number(b.getAttribute('data-toggle-stud')));
            const nextStatus = stud.status === 'active' ? 'inactive' : 'active';
            try {
              await global.CUET_API.patch(`/admin/students/${stud.id}/status`, { status: nextStatus });
              toast(`Student ${nextStatus === 'active' ? 'activated' : 'deactivated'}. History preserved.`, 'success');
              renderStudents(container, user);
            } catch (e) { toast(e.message, 'error'); }
          });
        });
        container.querySelectorAll('[data-del-stud]').forEach((b) => {
          b.addEventListener('click', async () => {
            const stud = state.studentsCache.find((x) => x.id === Number(b.getAttribute('data-del-stud')));
            if (!confirm(`Delete student "${stud.full_name}" (@${stud.username}) permanently? This removes their CUET profile and history.`)) return;
            try {
              await global.CUET_API.del(`/admin/students/${stud.id}`);
              toast('Student account deleted.', 'success');
              renderStudents(container, user);
            } catch (e) { toast(e.message, 'error'); }
          });
        });
      };

      draw();
      }, isStillHere);
    } catch (err) {
      container.innerHTML = `<div class="cuet-alert cuet-alert-danger">${esc(err.message)}</div>`;
    }
  }

  function openStudentModal(stud, onSaved) {
    const isEdit = Boolean(stud);
    const assignedIds = new Set((stud && stud.assigned_subjects ? stud.assigned_subjects : []).map((x) => x.id));
    openModal(isEdit ? `Edit Student: ${stud.full_name}` : 'Create New Student Account', `
      <form id="cuet-student-form" class="cuet-form">
        <div class="cuet-grid-2">
          <div class="cuet-field"><label>Full Name *</label><input class="cuet-input" name="full_name" required value="${esc(stud ? stud.full_name : '')}" /></div>
          <div class="cuet-field"><label>Username *</label><input class="cuet-input" name="username" required value="${esc(stud ? stud.username : '')}" /></div>
          <div class="cuet-field"><label>Student ID / Admission Number *</label><input class="cuet-input" name="student_id_number" required value="${esc(stud ? stud.student_id_number : '')}" /></div>
          <div class="cuet-field"><label>Phone Number *</label><input class="cuet-input" name="phone" required value="${esc(stud ? stud.phone : '')}" /></div>
          <div class="cuet-field"><label>Email (Optional)</label><input class="cuet-input" type="email" name="email" value="${esc(stud ? stud.email : '')}" /></div>
          <div class="cuet-field">
            <label>Account Status</label>
            <select class="cuet-select" name="status">
              <option value="active" ${!stud || stud.status === 'active' ? 'selected' : ''}>Active</option>
              <option value="inactive" ${stud && stud.status === 'inactive' ? 'selected' : ''}>Inactive</option>
            </select>
          </div>
        </div>
        ${!isEdit ? `<div class="cuet-field"><label>Initial Password (min 6 characters) *</label><input class="cuet-input" type="password" name="password" minlength="6" required /></div>` : ''}
        <div class="cuet-field">
          <label>Subject Assignment</label>
          <label class="cuet-checkbox-row" style="margin-bottom:6px;">
            <input type="checkbox" id="stud-assign-all" ${stud && stud.assign_all_subjects ? 'checked' : ''} />
            <strong>Assign All Subjects (including future subjects)</strong>
          </label>
          <div id="stud-subj-checklist" style="display:flex;flex-wrap:wrap;gap:10px;padding:10px;border:1px solid var(--cuet-border);border-radius:10px;">
            ${state.subjectsCache.map((s) => `
              <label class="cuet-checkbox-row">
                <input type="checkbox" class="stud-subj-cb" value="${s.id}" ${assignedIds.has(s.id) ? 'checked' : ''} />
                <span>${esc(s.name)}</span>
              </label>
            `).join('')}
          </div>
        </div>
        <div class="cuet-actions-row" style="justify-content:flex-end;">
          <button type="button" class="cuet-btn cuet-btn-secondary" id="stud-cancel">Cancel</button>
          <button type="submit" class="cuet-btn cuet-btn-primary">${isEdit ? 'Save Changes' : 'Create Student'}</button>
        </div>
      </form>
    `);

    const assignAllCb = document.getElementById('stud-assign-all');
    const checklist = document.getElementById('stud-subj-checklist');
    const syncChecklist = () => {
      checklist.style.opacity = assignAllCb.checked ? '0.45' : '1';
      checklist.querySelectorAll('input').forEach((i) => (i.disabled = assignAllCb.checked));
    };
    assignAllCb.addEventListener('change', syncChecklist);
    syncChecklist();

    document.getElementById('stud-cancel').addEventListener('click', closeModal);
    document.getElementById('cuet-student-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      const body = Object.fromEntries(fd.entries());
      body.assign_all_subjects = assignAllCb.checked;
      body.subject_ids = Array.from(document.querySelectorAll('.stud-subj-cb:checked')).map((i) => Number(i.value));

      try {
        if (isEdit) {
          await global.CUET_API.put(`/admin/students/${stud.id}`, body);
          toast('Student updated successfully.', 'success');
        } else {
          await global.CUET_API.post('/admin/students', body);
          toast('Student created successfully.', 'success');
        }
        closeModal();
        onSaved();
      } catch (err) { toast(err.message, 'error'); }
    });
  }

  function openResetPasswordModal(stud) {
    openModal(`Reset Password: ${stud.full_name}`, `
      <form id="cuet-reset-pw-form" class="cuet-form">
        <p style="margin:0;color:var(--cuet-text-muted);font-size:0.88rem;">Set a new password for student <strong>@${esc(stud.username)}</strong>.</p>
        <div class="cuet-field"><label>New Password (min 6 characters) *</label><input class="cuet-input" type="password" name="new_password" minlength="6" required /></div>
        <div class="cuet-actions-row" style="justify-content:flex-end;">
          <button type="button" class="cuet-btn cuet-btn-secondary" id="pw-cancel">Cancel</button>
          <button type="submit" class="cuet-btn cuet-btn-primary">Reset Password</button>
        </div>
      </form>
    `, 440);
    document.getElementById('pw-cancel').addEventListener('click', closeModal);
    document.getElementById('cuet-reset-pw-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const new_password = new FormData(e.target).get('new_password');
      try {
        await global.CUET_API.post(`/admin/students/${stud.id}/reset-password`, { new_password });
        toast('Password reset successfully.', 'success');
        closeModal();
      } catch (err) { toast(err.message, 'error'); }
    });
  }

  // =========================================================================
  // 2B. DEDICATED CUET ADMIN USERS MANAGEMENT (Main Application Admin only)
  // =========================================================================
  async function renderAdminUsers(container, user, isStillHere) {
    if (!user.isMainAdmin) {
      container.innerHTML = `<div class="cuet-alert cuet-alert-danger">Only Main Application Admin can manage CUET Admin accounts.</div>`;
      return;
    }
    try {
      await global.CUET_API.swrMany(['/admin/cuet-admins'], ([adminsRes]) => {
        const admins = adminsRes.admins || [];
        container.innerHTML = `
          <div class="cuet-page-header">
            <div>
              <h1 class="cuet-page-title">CUET Admin Users</h1>
              <p class="cuet-page-sub">Create and manage CUET Administrators. CUET Admins have full access to CUET only and cannot access the other 4 portal systems.</p>
            </div>
            <button type="button" class="cuet-btn cuet-btn-primary" id="btn-add-cuet-admin-page">
              <i class="fa-solid fa-user-plus"></i> Add Admin User
            </button>
          </div>

          <div class="cuet-card">
            <div class="cuet-table-wrap">
              <table class="cuet-table">
                <thead>
                  <tr>
                    <th>Full Name</th>
                    <th>Username</th>
                    <th>Email / Phone</th>
                    <th>Status</th>
                    <th>Last Active</th>
                    <th>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  ${admins.map((a) => `
                    <tr>
                      <td><strong>${esc(a.full_name)}</strong></td>
                      <td><code>@${esc(a.username)}</code></td>
                      <td>${esc(a.email || '—')}${a.phone ? '<br><small style="color:var(--cuet-text-muted)">' + esc(a.phone) + '</small>' : ''}</td>
                      <td><span class="cuet-badge ${a.status === 'active' ? 'cuet-badge-success' : 'cuet-badge-danger'}">${esc(a.status)}</span></td>
                      <td><small>${esc(formatDate(a.last_active_at || a.created_at))}</small></td>
                      <td>
                        <div class="cuet-actions-row">
                          <button type="button" class="cuet-btn cuet-btn-sm cuet-btn-secondary" data-edit-ca="${a.id}" title="Edit / Reset Password"><i class="fa-solid fa-pen"></i> Edit</button>
                          <button type="button" class="cuet-btn cuet-btn-sm ${a.status === 'active' ? 'cuet-btn-warning' : 'cuet-btn-primary'}" data-toggle-ca-pg="${a.id}" data-cur="${a.status}">${a.status === 'active' ? 'Disable' : 'Enable'}</button>
                          <button type="button" class="cuet-btn cuet-btn-sm cuet-btn-danger" data-del-ca-pg="${a.id}" title="Delete Admin"><i class="fa-solid fa-trash"></i></button>
                        </div>
                      </td>
                    </tr>
                  `).join('') || '<tr><td colspan="6" style="text-align:center;color:var(--cuet-text-muted)">No CUET Admin users added yet. Click &ldquo;Add Admin User&rdquo; above to create one.</td></tr>'}
                </tbody>
              </table>
            </div>
          </div>
        `;

        container.querySelector('#btn-add-cuet-admin-page').addEventListener('click', () => {
          openAdminUserFormModal(null, () => renderAdminUsers(container, user, isStillHere));
        });
        container.querySelectorAll('[data-edit-ca]').forEach((b) => {
          b.addEventListener('click', () => {
            const adm = admins.find((x) => x.id === Number(b.getAttribute('data-edit-ca')));
            openAdminUserFormModal(adm, () => renderAdminUsers(container, user, isStillHere));
          });
        });
        container.querySelectorAll('[data-toggle-ca-pg]').forEach((b) => {
          b.addEventListener('click', async () => {
            const next = b.getAttribute('data-cur') === 'active' ? 'inactive' : 'active';
            try {
              await global.CUET_API.put(`/admin/cuet-admins/${b.getAttribute('data-toggle-ca-pg')}`, { status: next });
              toast(`Admin ${next === 'active' ? 'enabled' : 'disabled'}.`, 'success');
              renderAdminUsers(container, user, isStillHere);
            } catch (err) { toast(err.message, 'error'); }
          });
        });
        container.querySelectorAll('[data-del-ca-pg]').forEach((b) => {
          b.addEventListener('click', async () => {
            if (!confirm('Delete this CUET Admin user account permanently?')) return;
            try {
              await global.CUET_API.del(`/admin/cuet-admins/${b.getAttribute('data-del-ca-pg')}`);
              toast('CUET Admin deleted.', 'success');
              renderAdminUsers(container, user, isStillHere);
            } catch (err) { toast(err.message, 'error'); }
          });
        });
      }, isStillHere);
    } catch (err) {
      container.innerHTML = `<div class="cuet-alert cuet-alert-danger">${esc(err.message)}</div>`;
    }
  }

  function openAdminUserFormModal(adm, onSaved) {
    const isEdit = Boolean(adm);
    openModal(isEdit ? `Edit CUET Admin: ${adm.full_name}` : 'Add New CUET Admin User', `
      <form id="cuet-admin-user-form" class="cuet-form">
        <div class="cuet-grid-2">
          <div class="cuet-field"><label>Full Name *</label><input class="cuet-input" name="full_name" required value="${esc(adm ? adm.full_name : '')}" /></div>
          <div class="cuet-field"><label>Username *</label><input class="cuet-input" name="username" required value="${esc(adm ? adm.username : '')}" ${isEdit ? 'disabled' : ''} /></div>
          <div class="cuet-field"><label>Email (Optional)</label><input class="cuet-input" type="email" name="email" value="${esc(adm ? adm.email : '')}" /></div>
          <div class="cuet-field"><label>Phone (Optional)</label><input class="cuet-input" name="phone" value="${esc(adm ? adm.phone : '')}" /></div>
          <div class="cuet-field">
            <label>${isEdit ? 'New Password (leave blank to keep existing)' : 'Password (min 6 characters) *'}</label>
            <input class="cuet-input" type="password" name="password" minlength="6" ${isEdit ? '' : 'required'} />
          </div>
          <div class="cuet-field">
            <label>Account Status</label>
            <select class="cuet-select" name="status">
              <option value="active" ${!adm || adm.status === 'active' ? 'selected' : ''}>Active</option>
              <option value="inactive" ${adm && adm.status === 'inactive' ? 'selected' : ''}>Inactive</option>
            </select>
          </div>
        </div>
        <div class="cuet-actions-row" style="justify-content:flex-end;">
          <button type="button" class="cuet-btn cuet-btn-secondary" id="adm-cancel">Cancel</button>
          <button type="submit" class="cuet-btn cuet-btn-primary">${isEdit ? 'Save Admin Changes' : 'Create Admin User'}</button>
        </div>
      </form>
    `);

    document.getElementById('adm-cancel').addEventListener('click', closeModal);
    document.getElementById('cuet-admin-user-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const body = Object.fromEntries(new FormData(e.target).entries());
      if (isEdit && !body.password) delete body.password;
      try {
        if (isEdit) {
          await global.CUET_API.put(`/admin/cuet-admins/${adm.id}`, body);
          toast('CUET Admin updated.', 'success');
        } else {
          await global.CUET_API.post('/admin/cuet-admins', body);
          toast('CUET Admin created successfully.', 'success');
        }
        closeModal();
        onSaved();
      } catch (err) { toast(err.message, 'error'); }
    });
  }

  function openCuetAdminsModal(admins, onRefresh) {
    openModal('Manage CUET Administrators', `
      <form id="cuet-new-admin-form" class="cuet-form" style="margin-bottom:18px;padding-bottom:16px;border-bottom:1px solid var(--cuet-border);">
        <div class="cuet-grid-2">
          <div class="cuet-field"><label>Full Name *</label><input class="cuet-input" name="full_name" required /></div>
          <div class="cuet-field"><label>Username *</label><input class="cuet-input" name="username" required /></div>
          <div class="cuet-field"><label>Password (min 6) *</label><input class="cuet-input" type="password" name="password" minlength="6" required /></div>
          <div class="cuet-field"><label>Email</label><input class="cuet-input" type="email" name="email" /></div>
        </div>
        <button type="submit" class="cuet-btn cuet-btn-primary"><i class="fa-solid fa-plus"></i> Create CUET Admin</button>
      </form>
      <div class="cuet-table-wrap">
        <table class="cuet-table">
          <thead><tr><th>Name</th><th>Username</th><th>Status</th><th>Action</th></tr></thead>
          <tbody>
            ${admins.map((a) => `
              <tr>
                <td>${esc(a.full_name)}</td>
                <td>@${esc(a.username)}</td>
                <td><span class="cuet-badge ${a.status === 'active' ? 'cuet-badge-success' : 'cuet-badge-danger'}">${esc(a.status)}</span></td>
                <td>
                  <button type="button" class="cuet-btn cuet-btn-sm cuet-btn-warning" data-toggle-ca="${a.id}" data-cur="${a.status}">${a.status === 'active' ? 'Disable' : 'Enable'}</button>
                  <button type="button" class="cuet-btn cuet-btn-sm cuet-btn-danger" data-del-ca="${a.id}"><i class="fa-solid fa-trash"></i></button>
                </td>
              </tr>
            `).join('') || '<tr><td colspan="4" style="text-align:center;color:var(--cuet-text-muted)">No CUET Admins created yet.</td></tr>'}
          </tbody>
        </table>
      </div>
    `);

    document.getElementById('cuet-new-admin-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        await global.CUET_API.post('/admin/cuet-admins', Object.fromEntries(new FormData(e.target).entries()));
        toast('CUET Admin created.', 'success');
        closeModal();
        onRefresh();
      } catch (err) { toast(err.message, 'error'); }
    });
    document.querySelectorAll('[data-toggle-ca]').forEach((b) => {
      b.addEventListener('click', async () => {
        const next = b.getAttribute('data-cur') === 'active' ? 'inactive' : 'active';
        try {
          await global.CUET_API.put(`/admin/cuet-admins/${b.getAttribute('data-toggle-ca')}`, { status: next });
          toast('CUET Admin status updated.', 'success');
          closeModal();
          onRefresh();
        } catch (err) { toast(err.message, 'error'); }
      });
    });
    document.querySelectorAll('[data-del-ca]').forEach((b) => {
      b.addEventListener('click', async () => {
        if (!confirm('Delete this CUET Admin account?')) return;
        try {
          await global.CUET_API.del(`/admin/cuet-admins/${b.getAttribute('data-del-ca')}`);
          toast('CUET Admin removed.', 'success');
          closeModal();
          onRefresh();
        } catch (err) { toast(err.message, 'error'); }
      });
    });
  }

  // =========================================================================
  // 3. SUBJECT & UNIT MANAGEMENT (Strict hierarchy: Subject -> Units -> MCQs / Notes)
  // =========================================================================
  async function renderSubjectsAndUnits(container, isStillHere) {
    try {
      await global.CUET_API.swrMany(['/admin/subjects', '/admin/units'], ([subjRes, unitRes]) => {
      const subjects = subjRes.subjects || [];
      const units = unitRes.units || [];
      state.subjectsCache = subjects;
      state.unitsCache = units;
      if (!state.selectedSubjectForUnits || !subjects.some((s) => s.id === state.selectedSubjectForUnits)) {
        state.selectedSubjectForUnits = subjects[0] ? subjects[0].id : null;
      }

      const activeSubj = subjects.find((s) => s.id === state.selectedSubjectForUnits);
      const subjUnits = units.filter((u) => u.subject_id === state.selectedSubjectForUnits);

      container.innerHTML = `
        <div class="cuet-page-header">
          <div>
            <h1 class="cuet-page-title">Subjects &amp; Units</h1>
            <p class="cuet-page-sub">Default order: 1. MSW, 2. Applied Psychology. Disabled items appear Locked to students.</p>
          </div>
          <div class="cuet-actions-row">
            <button type="button" class="cuet-btn cuet-btn-primary" id="btn-add-subject"><i class="fa-solid fa-plus"></i> Add Subject</button>
          </div>
        </div>

        <div class="cuet-grid-2">
          <div class="cuet-card">
            <div class="cuet-card-header"><h2 class="cuet-card-title">Subjects (${subjects.length})</h2></div>
            <div style="display:flex;flex-direction:column;gap:10px;">
              ${subjects.map((s, idx) => `
                <div style="padding:12px;border:1.5px solid ${s.id === state.selectedSubjectForUnits ? 'var(--cuet-primary)' : 'var(--cuet-border)'};border-radius:12px;background:${s.id === state.selectedSubjectForUnits ? 'var(--cuet-primary-soft)' : 'var(--cuet-surface-alt)'};">
                  <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
                    <button type="button" class="cuet-btn cuet-btn-ghost" style="padding:2px 6px;font-size:0.98rem;font-weight:700;color:var(--cuet-text);" data-pick-subj="${s.id}">
                      ${idx + 1}. ${esc(s.name)}
                    </button>
                    <span class="cuet-badge ${s.is_enabled ? 'cuet-badge-success' : 'cuet-badge-warning'}">${s.is_enabled ? 'Enabled' : 'Locked'}</span>
                  </div>
                  <div style="font-size:0.78rem;color:var(--cuet-text-muted);margin:4px 0 10px 6px;">${s.units_count} Units &bull; ${s.questions_count} MCQs &bull; ${s.notes_count} Notes</div>
                  <div class="cuet-actions-row">
                    <button type="button" class="cuet-btn cuet-btn-sm cuet-btn-secondary" data-move-subj="${s.id}" data-dir="-1" ${idx === 0 ? 'disabled' : ''} title="Move Up"><i class="fa-solid fa-arrow-up"></i></button>
                    <button type="button" class="cuet-btn cuet-btn-sm cuet-btn-secondary" data-move-subj="${s.id}" data-dir="1" ${idx === subjects.length - 1 ? 'disabled' : ''} title="Move Down"><i class="fa-solid fa-arrow-down"></i></button>
                    <button type="button" class="cuet-btn cuet-btn-sm cuet-btn-secondary" data-edit-subj="${s.id}"><i class="fa-solid fa-pen"></i> Edit</button>
                    <button type="button" class="cuet-btn cuet-btn-sm ${s.is_enabled ? 'cuet-btn-warning' : 'cuet-btn-primary'}" data-toggle-subj="${s.id}">${s.is_enabled ? 'Lock' : 'Unlock'}</button>
                    <button type="button" class="cuet-btn cuet-btn-sm cuet-btn-danger" data-del-subj="${s.id}"><i class="fa-solid fa-trash"></i></button>
                  </div>
                </div>
              `).join('')}
            </div>
          </div>

          <div class="cuet-card">
            <div class="cuet-card-header">
              <h2 class="cuet-card-title">${activeSubj ? `Units in ${esc(activeSubj.name)}` : 'Select a Subject'}</h2>
              ${activeSubj ? `<button type="button" class="cuet-btn cuet-btn-sm cuet-btn-primary" id="btn-add-unit"><i class="fa-solid fa-plus"></i> Add Unit</button>` : ''}
            </div>
            <div style="display:flex;flex-direction:column;gap:10px;">
              ${subjUnits.map((u, idx) => `
                <div style="padding:12px;border:1px solid var(--cuet-border);border-radius:12px;background:var(--cuet-surface-alt);">
                  <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
                    <strong>Unit ${u.unit_number}: ${esc(u.name)}</strong>
                    <span class="cuet-badge ${u.is_enabled ? 'cuet-badge-success' : 'cuet-badge-warning'}">${u.is_enabled ? 'Enabled' : 'Locked'}</span>
                  </div>
                  <div style="font-size:0.78rem;color:var(--cuet-text-muted);margin:4px 0 8px;">${u.questions_count} MCQs &bull; ${u.notes_count} Notes</div>
                  <div class="cuet-actions-row">
                    <button type="button" class="cuet-btn cuet-btn-sm cuet-btn-secondary" data-move-unit="${u.id}" data-dir="-1" ${idx === 0 ? 'disabled' : ''}><i class="fa-solid fa-arrow-up"></i></button>
                    <button type="button" class="cuet-btn cuet-btn-sm cuet-btn-secondary" data-move-unit="${u.id}" data-dir="1" ${idx === subjUnits.length - 1 ? 'disabled' : ''}><i class="fa-solid fa-arrow-down"></i></button>
                    <button type="button" class="cuet-btn cuet-btn-sm cuet-btn-secondary" data-edit-unit="${u.id}"><i class="fa-solid fa-pen"></i> Edit</button>
                    <button type="button" class="cuet-btn cuet-btn-sm ${u.is_enabled ? 'cuet-btn-warning' : 'cuet-btn-primary'}" data-toggle-unit="${u.id}">${u.is_enabled ? 'Lock' : 'Unlock'}</button>
                    <button type="button" class="cuet-btn cuet-btn-sm cuet-btn-danger" data-del-unit="${u.id}"><i class="fa-solid fa-trash"></i></button>
                  </div>
                </div>
              `).join('') || '<p style="color:var(--cuet-text-muted)">No units added yet for this subject.</p>'}
            </div>
          </div>
        </div>
      `;

      container.querySelector('#btn-add-subject').addEventListener('click', () => openSubjectModal(null, () => renderSubjectsAndUnits(container)));
      if (container.querySelector('#btn-add-unit')) {
        container.querySelector('#btn-add-unit').addEventListener('click', () => openUnitModal(null, activeSubj.id, () => renderSubjectsAndUnits(container)));
      }
      container.querySelectorAll('[data-pick-subj]').forEach((b) => {
        b.addEventListener('click', () => {
          state.selectedSubjectForUnits = Number(b.getAttribute('data-pick-subj'));
          renderSubjectsAndUnits(container);
        });
      });
      container.querySelectorAll('[data-move-subj]').forEach((b) => {
        b.addEventListener('click', async () => {
          const id = Number(b.getAttribute('data-move-subj'));
          const dir = Number(b.getAttribute('data-dir'));
          const ids = subjects.map((x) => x.id);
          const idx = ids.indexOf(id);
          const swap = idx + dir;
          if (swap < 0 || swap >= ids.length) return;
          [ids[idx], ids[swap]] = [ids[swap], ids[idx]];
          await global.CUET_API.put('/admin/subjects/reorder', { orderedIds: ids });
          toast('Subject order updated.', 'success');
          renderSubjectsAndUnits(container);
        });
      });
      container.querySelectorAll('[data-edit-subj]').forEach((b) => {
        b.addEventListener('click', () => {
          const s = subjects.find((x) => x.id === Number(b.getAttribute('data-edit-subj')));
          openSubjectModal(s, () => renderSubjectsAndUnits(container));
        });
      });
      container.querySelectorAll('[data-toggle-subj]').forEach((b) => {
        b.addEventListener('click', async () => {
          const s = subjects.find((x) => x.id === Number(b.getAttribute('data-toggle-subj')));
          await global.CUET_API.put(`/admin/subjects/${s.id}`, { is_enabled: !s.is_enabled });
          toast(`Subject ${!s.is_enabled ? 'enabled' : 'locked'}.`, 'success');
          renderSubjectsAndUnits(container);
        });
      });
      container.querySelectorAll('[data-del-subj]').forEach((b) => {
        b.addEventListener('click', async () => {
          const s = subjects.find((x) => x.id === Number(b.getAttribute('data-del-subj')));
          if (!confirm(`Delete subject "${s.name}" and all its units, MCQs, and notes?`)) return;
          await global.CUET_API.del(`/admin/subjects/${s.id}`);
          toast('Subject deleted.', 'success');
          renderSubjectsAndUnits(container);
        });
      });

      container.querySelectorAll('[data-move-unit]').forEach((b) => {
        b.addEventListener('click', async () => {
          const id = Number(b.getAttribute('data-move-unit'));
          const dir = Number(b.getAttribute('data-dir'));
          const ids = subjUnits.map((x) => x.id);
          const idx = ids.indexOf(id);
          const swap = idx + dir;
          if (swap < 0 || swap >= ids.length) return;
          [ids[idx], ids[swap]] = [ids[swap], ids[idx]];
          await global.CUET_API.put('/admin/units/reorder', { subject_id: activeSubj.id, orderedIds: ids });
          toast('Unit order updated.', 'success');
          renderSubjectsAndUnits(container);
        });
      });
      container.querySelectorAll('[data-edit-unit]').forEach((b) => {
        b.addEventListener('click', () => {
          const u = subjUnits.find((x) => x.id === Number(b.getAttribute('data-edit-unit')));
          openUnitModal(u, activeSubj.id, () => renderSubjectsAndUnits(container));
        });
      });
      container.querySelectorAll('[data-toggle-unit]').forEach((b) => {
        b.addEventListener('click', async () => {
          const u = subjUnits.find((x) => x.id === Number(b.getAttribute('data-toggle-unit')));
          await global.CUET_API.put(`/admin/units/${u.id}`, { is_enabled: !u.is_enabled });
          toast(`Unit ${!u.is_enabled ? 'enabled' : 'locked'}.`, 'success');
          renderSubjectsAndUnits(container);
        });
      });
      container.querySelectorAll('[data-del-unit]').forEach((b) => {
        b.addEventListener('click', async () => {
          const u = subjUnits.find((x) => x.id === Number(b.getAttribute('data-del-unit')));
          if (!confirm(`Delete Unit "${u.name}" and all its MCQs and notes?`)) return;
          await global.CUET_API.del(`/admin/units/${u.id}`);
          toast('Unit deleted.', 'success');
          renderSubjectsAndUnits(container);
        });
      });
      }, isStillHere);
    } catch (err) {
      container.innerHTML = `<div class="cuet-alert cuet-alert-danger">${esc(err.message)}</div>`;
    }
  }

  function openSubjectModal(subj, onSaved) {
    const isEdit = Boolean(subj);
    openModal(isEdit ? `Edit Subject: ${subj.name}` : 'Add New Subject', `
      <form id="cuet-subj-form" class="cuet-form">
        <div class="cuet-field"><label>Subject Name *</label><input class="cuet-input" name="name" required value="${esc(subj ? subj.name : '')}" /></div>
        <div class="cuet-field"><label>Description</label><textarea class="cuet-textarea" name="description" rows="3">${esc(subj ? subj.description : '')}</textarea></div>
        <label class="cuet-checkbox-row"><input type="checkbox" name="is_enabled" ${!subj || subj.is_enabled ? 'checked' : ''} /><span>Enabled (visible &amp; accessible to assigned students)</span></label>
        <div class="cuet-actions-row" style="justify-content:flex-end;">
          <button type="button" class="cuet-btn cuet-btn-secondary" id="subj-cancel">Cancel</button>
          <button type="submit" class="cuet-btn cuet-btn-primary">${isEdit ? 'Save Subject' : 'Create Subject'}</button>
        </div>
      </form>
    `, 480);
    document.getElementById('subj-cancel').addEventListener('click', closeModal);
    document.getElementById('cuet-subj-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      const body = {
        name: fd.get('name'),
        description: fd.get('description'),
        is_enabled: Boolean(e.target.querySelector('[name="is_enabled"]').checked)
      };
      try {
        if (isEdit) await global.CUET_API.put(`/admin/subjects/${subj.id}`, body);
        else await global.CUET_API.post('/admin/subjects', body);
        toast('Subject saved.', 'success');
        closeModal();
        onSaved();
      } catch (err) { toast(err.message, 'error'); }
    });
  }

  function openUnitModal(unit, subjectId, onSaved) {
    const isEdit = Boolean(unit);
    openModal(isEdit ? `Edit Unit: ${unit.name}` : 'Add Unit', `
      <form id="cuet-unit-form" class="cuet-form">
        <div class="cuet-grid-2">
          <div class="cuet-field"><label>Unit Number *</label><input class="cuet-input" type="number" min="1" name="unit_number" required value="${esc(unit ? unit.unit_number : '1')}" /></div>
          <div class="cuet-field"><label>Unit Name *</label><input class="cuet-input" name="name" required value="${esc(unit ? unit.name : '')}" /></div>
        </div>
        <div class="cuet-field"><label>Description</label><textarea class="cuet-textarea" name="description" rows="2">${esc(unit ? unit.description : '')}</textarea></div>
        <label class="cuet-checkbox-row"><input type="checkbox" name="is_enabled" ${!unit || unit.is_enabled ? 'checked' : ''} /><span>Enabled (unlocked for student study)</span></label>
        <div class="cuet-actions-row" style="justify-content:flex-end;">
          <button type="button" class="cuet-btn cuet-btn-secondary" id="unit-cancel">Cancel</button>
          <button type="submit" class="cuet-btn cuet-btn-primary">${isEdit ? 'Save Unit' : 'Create Unit'}</button>
        </div>
      </form>
    `, 500);
    document.getElementById('unit-cancel').addEventListener('click', closeModal);
    document.getElementById('cuet-unit-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      const body = {
        subject_id: subjectId,
        unit_number: Number(fd.get('unit_number')),
        name: fd.get('name'),
        description: fd.get('description'),
        is_enabled: Boolean(e.target.querySelector('[name="is_enabled"]').checked)
      };
      try {
        if (isEdit) await global.CUET_API.put(`/admin/units/${unit.id}`, body);
        else await global.CUET_API.post('/admin/units', body);
        toast('Unit saved.', 'success');
        closeModal();
        onSaved();
      } catch (err) { toast(err.message, 'error'); }
    });
  }

  // =========================================================================
  // 4. MANUAL MCQ MANAGEMENT (Text-only 4 options + optional Quick Note)
  // =========================================================================
  async function renderMcqManager(container, filterState = {}, isStillHere) {
    try {
      const fSubj = filterState.subject_id || '';
      const fUnit = filterState.unit_id || '';
      const fSearch = filterState.search || '';
      const page = filterState.page || 1;

      const qs = new URLSearchParams({ page: String(page), limit: '20' });
      if (fSubj) qs.set('subject_id', fSubj);
      if (fUnit) qs.set('unit_id', fUnit);
      if (fSearch) qs.set('search', fSearch);

      await global.CUET_API.swrMany(
        ['/admin/subjects', '/admin/units', '/admin/questions?' + qs.toString()],
        ([subjRes, unitRes, qRes]) => {
      state.subjectsCache = subjRes.subjects || [];
      state.unitsCache = unitRes.units || [];
      const questions = qRes.questions || [];
      const total = qRes.total || 0;
      const filteredUnits = fSubj ? state.unitsCache.filter((u) => String(u.subject_id) === String(fSubj)) : state.unitsCache;

      container.innerHTML = `
        <div class="cuet-page-header">
          <div>
            <h1 class="cuet-page-title">MCQ Question Bank</h1>
            <p class="cuet-page-sub">Text-only 4-option MCQs with optional Quick Note. (${total} active questions)</p>
          </div>
          <div class="cuet-actions-row">
            <button type="button" class="cuet-btn cuet-btn-secondary" id="btn-go-excel"><i class="fa-solid fa-file-excel"></i> Bulk Excel Upload</button>
            <button type="button" class="cuet-btn cuet-btn-primary" id="btn-add-mcq"><i class="fa-solid fa-plus"></i> Add Question</button>
          </div>
        </div>

        <div class="cuet-card">
          <div class="cuet-actions-row" style="margin-bottom:14px;">
            <select id="mcq-f-subj" class="cuet-select" style="max-width:220px;">
              <option value="">All Subjects</option>
              ${state.subjectsCache.map((s) => `<option value="${s.id}" ${String(fSubj) === String(s.id) ? 'selected' : ''}>${esc(s.name)}</option>`).join('')}
            </select>
            <select id="mcq-f-unit" class="cuet-select" style="max-width:240px;">
              <option value="">All Units</option>
              ${filteredUnits.map((u) => `<option value="${u.id}" ${String(fUnit) === String(u.id) ? 'selected' : ''}>Unit ${u.unit_number}: ${esc(u.name)}</option>`).join('')}
            </select>
            <input type="search" id="mcq-f-search" class="cuet-input" style="max-width:280px;" placeholder="Search question or quick note..." value="${esc(fSearch)}" />
            <button type="button" class="cuet-btn cuet-btn-secondary" id="mcq-f-apply">Filter</button>
          </div>

          <div class="cuet-table-wrap">
            <table class="cuet-table">
              <thead><tr><th>Subject / Unit</th><th>Question &amp; Options</th><th>Answer</th><th>Quick Note</th><th>Actions</th></tr></thead>
              <tbody>
                ${questions.map((q) => `
                  <tr>
                    <td><strong>${esc(q.subject_name)}</strong><br><small style="color:var(--cuet-text-muted)">Unit ${q.unit_number}: ${esc(q.unit_name)}</small></td>
                    <td style="max-width:440px;">
                      <div style="font-weight:600;margin-bottom:4px;">${esc(q.question_text)}</div>
                      <small style="color:var(--cuet-text-muted)">A) ${esc(q.option_a)} &bull; B) ${esc(q.option_b)} &bull; C) ${esc(q.option_c)} &bull; D) ${esc(q.option_d)}</small>
                    </td>
                    <td><span class="cuet-badge cuet-badge-success">${esc(q.correct_option)}</span></td>
                    <td style="max-width:220px;"><small>${esc(q.quick_note || '—')}</small></td>
                    <td>
                      <div class="cuet-actions-row">
                        <button type="button" class="cuet-btn cuet-btn-sm cuet-btn-secondary" data-edit-mcq="${q.id}"><i class="fa-solid fa-pen"></i></button>
                        <button type="button" class="cuet-btn cuet-btn-sm cuet-btn-danger" data-del-mcq="${q.id}"><i class="fa-solid fa-trash"></i></button>
                      </div>
                    </td>
                  </tr>
                `).join('') || '<tr><td colspan="5" style="text-align:center;color:var(--cuet-text-muted)">No MCQs found for selected filters.</td></tr>'}
              </tbody>
            </table>
          </div>

          <div class="cuet-actions-row" style="justify-content:space-between;margin-top:14px;">
            <small style="color:var(--cuet-text-muted)">Page ${page} of ${Math.max(1, Math.ceil(total / 20))}</small>
            <div class="cuet-actions-row">
              <button type="button" class="cuet-btn cuet-btn-sm cuet-btn-secondary" id="mcq-prev" ${page <= 1 ? 'disabled' : ''}>Previous</button>
              <button type="button" class="cuet-btn cuet-btn-sm cuet-btn-secondary" id="mcq-next" ${page * 20 >= total ? 'disabled' : ''}>Next</button>
            </div>
          </div>
        </div>
      `;

      const applyFilters = (nextPage = 1) => renderMcqManager(container, {
        subject_id: container.querySelector('#mcq-f-subj').value,
        unit_id: container.querySelector('#mcq-f-unit').value,
        search: container.querySelector('#mcq-f-search').value,
        page: nextPage
      });

      container.querySelector('#mcq-f-subj').addEventListener('change', () => {
        container.querySelector('#mcq-f-unit').value = '';
        applyFilters(1);
      });
      container.querySelector('#mcq-f-unit').addEventListener('change', () => applyFilters(1));
      container.querySelector('#mcq-f-search').addEventListener('keydown', (e) => {
        if (e.key === 'Enter') { e.preventDefault(); applyFilters(1); }
      });
      container.querySelector('#mcq-f-apply').addEventListener('click', () => applyFilters(1));
      container.querySelector('#mcq-prev').addEventListener('click', () => applyFilters(page - 1));
      container.querySelector('#mcq-next').addEventListener('click', () => applyFilters(page + 1));
      container.querySelector('#btn-go-excel').addEventListener('click', () => global.CUET_APP.navigate('excel-upload'));
      container.querySelector('#btn-add-mcq').addEventListener('click', () => openMcqModal(null, fSubj, fUnit, () => applyFilters(page)));
      container.querySelectorAll('[data-edit-mcq]').forEach((b) => {
        b.addEventListener('click', () => {
          const item = questions.find((x) => x.id === Number(b.getAttribute('data-edit-mcq')));
          openMcqModal(item, null, null, () => applyFilters(page));
        });
      });
      container.querySelectorAll('[data-del-mcq]').forEach((b) => {
        b.addEventListener('click', async () => {
          if (!confirm('Remove this MCQ from active questions? Historical student attempt records will be preserved.')) return;
          await global.CUET_API.del(`/admin/questions/${b.getAttribute('data-del-mcq')}`);
          toast('Question removed.', 'success');
          applyFilters(page);
        });
      });
      }, isStillHere);
    } catch (err) {
      container.innerHTML = `<div class="cuet-alert cuet-alert-danger">${esc(err.message)}</div>`;
    }
  }

  function openMcqModal(q, defaultSubj, defaultUnit, onSaved) {
    const isEdit = Boolean(q);
    const initialSubj = q ? q.subject_id : (defaultSubj || (state.subjectsCache[0] && state.subjectsCache[0].id) || '');
    const buildUnitOpts = (subjId, selectedUnit) => state.unitsCache
      .filter((u) => String(u.subject_id) === String(subjId))
      .map((u) => `<option value="${u.id}" ${String(u.id) === String(selectedUnit) ? 'selected' : ''}>Unit ${u.unit_number}: ${esc(u.name)}</option>`)
      .join('');

    openModal(isEdit ? 'Edit MCQ Question' : 'Add Manual MCQ Question', `
      <form id="cuet-mcq-form" class="cuet-form">
        <div class="cuet-grid-2">
          <div class="cuet-field">
            <label>Subject *</label>
            <select class="cuet-select" name="subject_id" id="mcq-modal-subj" required>
              ${state.subjectsCache.map((s) => `<option value="${s.id}" ${String(s.id) === String(initialSubj) ? 'selected' : ''}>${esc(s.name)}</option>`).join('')}
            </select>
          </div>
          <div class="cuet-field">
            <label>Unit *</label>
            <select class="cuet-select" name="unit_id" id="mcq-modal-unit" required>
              ${buildUnitOpts(initialSubj, q ? q.unit_id : defaultUnit)}
            </select>
          </div>
        </div>
        <div class="cuet-field"><label>Question Text *</label><textarea class="cuet-textarea" name="question_text" rows="3" required>${esc(q ? q.question_text : '')}</textarea></div>
        <div class="cuet-grid-2">
          <div class="cuet-field"><label>Option A *</label><input class="cuet-input" name="option_a" required value="${esc(q ? q.option_a : '')}" /></div>
          <div class="cuet-field"><label>Option B *</label><input class="cuet-input" name="option_b" required value="${esc(q ? q.option_b : '')}" /></div>
          <div class="cuet-field"><label>Option C *</label><input class="cuet-input" name="option_c" required value="${esc(q ? q.option_c : '')}" /></div>
          <div class="cuet-field"><label>Option D *</label><input class="cuet-input" name="option_d" required value="${esc(q ? q.option_d : '')}" /></div>
        </div>
        <div class="cuet-grid-2">
          <div class="cuet-field">
            <label>Correct Answer *</label>
            <select class="cuet-select" name="correct_option" required>
              ${['A', 'B', 'C', 'D'].map((opt) => `<option value="${opt}" ${q && q.correct_option === opt ? 'selected' : ''}>Option ${opt}</option>`).join('')}
            </select>
          </div>
          <div class="cuet-field"><label>Quick Note (Optional)</label><input class="cuet-input" name="quick_note" placeholder="Shown automatically when answered wrong" value="${esc(q ? q.quick_note : '')}" /></div>
        </div>
        <div class="cuet-actions-row" style="justify-content:flex-end;">
          <button type="button" class="cuet-btn cuet-btn-secondary" id="mcq-cancel">Cancel</button>
          <button type="submit" class="cuet-btn cuet-btn-primary">${isEdit ? 'Save Changes' : 'Add Question'}</button>
        </div>
      </form>
    `);

    const sEl = document.getElementById('mcq-modal-subj');
    const uEl = document.getElementById('mcq-modal-unit');
    sEl.addEventListener('change', () => { uEl.innerHTML = buildUnitOpts(sEl.value, ''); });
    document.getElementById('mcq-cancel').addEventListener('click', closeModal);
    document.getElementById('cuet-mcq-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const body = Object.fromEntries(new FormData(e.target).entries());
      try {
        if (isEdit) await global.CUET_API.put(`/admin/questions/${q.id}`, body);
        else await global.CUET_API.post('/admin/questions', body);
        toast('Question saved.', 'success');
        closeModal();
        onSaved();
      } catch (err) { toast(err.message, 'error'); }
    });
  }

  // =========================================================================
  // 5. EXCEL MCQ UPLOAD (Template, Preview, Strict/Partial, Add/Replace, History)
  // =========================================================================
  async function renderExcelUpload(container, isStillHere) {
    try {
      await global.CUET_API.swrMany(['/admin/subjects', '/admin/units', '/admin/mcq-excel/history'], ([subjRes, unitRes, histRes]) => {
      const subjects = subjRes.subjects || [];
      const units = unitRes.units || [];
      state.subjectsCache = subjects;
      state.unitsCache = units;
      const history = histRes.history || [];

      const buildUnitOptions = (subjId) => {
        const subUnits = units.filter((u) => String(u.subject_id) === String(subjId));
        return `<option value="">Map from Excel Column (Unit Number / Unit Name)</option>` +
          subUnits.map((u) => `<option value="${u.id}">Unit ${u.unit_number}: ${esc(u.name)}</option>`).join('');
      };
      const initialSubjId = subjects[0] ? subjects[0].id : '';

      container.innerHTML = `
        <div class="cuet-page-header">
          <div>
            <h1 class="cuet-page-title">Excel MCQ Bulk Upload</h1>
            <p class="cuet-page-sub">Select a Subject and optionally a specific Unit (or map per-row via Excel&apos;s Unit Number / Unit Name column).</p>
          </div>
          <button type="button" class="cuet-btn cuet-btn-accent" id="btn-dl-template"><i class="fa-solid fa-download"></i> Download Sample Excel Template</button>
        </div>

        <div class="cuet-card">
          <div class="cuet-grid-2" style="margin-bottom:14px;">
            <div class="cuet-field">
              <label>Target Subject *</label>
              <select id="xl-subject" class="cuet-select">
                ${subjects.map((s) => `<option value="${s.id}">${esc(s.name)}</option>`).join('')}
              </select>
            </div>
            <div class="cuet-field">
              <label>Target Unit (Optional)</label>
              <select id="xl-unit" class="cuet-select">
                ${buildUnitOptions(initialSubjId)}
              </select>
            </div>
            <div class="cuet-field">
              <label>Re-upload Import Mode</label>
              <select id="xl-import-mode" class="cuet-select">
                <option value="add_only">Add Only (Keep existing, add new valid)</option>
                <option value="replace_all">Replace All (Replace subject MCQs safely)</option>
              </select>
            </div>
            <div class="cuet-field">
              <label>Validation Mode</label>
              <select id="xl-val-mode" class="cuet-select">
                <option value="strict">Strict Validation (Reject file on any error/duplicate)</option>
                <option value="partial">Partial Upload (Import valid, skip invalid/duplicate)</option>
              </select>
            </div>
          </div>

          <div id="xl-no-units-warn" class="cuet-alert cuet-alert-warning ${units.some((u) => String(u.subject_id) === String(initialSubjId)) ? 'hidden' : ''}" style="margin-bottom:14px;">
            <strong>No Units Created Yet:</strong> Please add at least one unit under <strong>Subjects &amp; Units</strong> for the selected subject before uploading Excel MCQs.
          </div>

          <div id="xl-replace-warn" class="cuet-alert cuet-alert-warning hidden" style="margin-bottom:14px;">
            <strong>Replace All Mode Selected:</strong> Existing active MCQs for this subject will be replaced, while historical student performance attempts remain preserved.
            <label class="cuet-checkbox-row" style="margin-top:8px;color:inherit;">
              <input type="checkbox" id="xl-confirm-replace" />
              <span>I confirm replacing existing MCQs for this subject</span>
            </label>
          </div>

          <div class="cuet-actions-row">
            <input type="file" id="xl-file-input" accept=".xlsx,.xls,.csv" class="cuet-input" style="max-width:340px;" />
            <button type="button" class="cuet-btn cuet-btn-secondary" id="xl-preview-btn"><i class="fa-solid fa-magnifying-glass"></i> Preview &amp; Validate</button>
            <button type="button" class="cuet-btn cuet-btn-primary hidden" id="xl-import-btn"><i class="fa-solid fa-check"></i> Confirm Import</button>
          </div>

          <div id="xl-preview-area" style="margin-top:16px;"></div>
        </div>

        <div class="cuet-card">
          <div class="cuet-card-header"><h2 class="cuet-card-title">Excel Upload History</h2></div>
          <div class="cuet-table-wrap">
            <table class="cuet-table">
              <thead><tr><th>Date</th><th>File</th><th>Subject</th><th>By</th><th>Mode</th><th>Rows (OK / Fail / Dup)</th><th>Status</th></tr></thead>
              <tbody>
                ${history.map((h) => `
                  <tr>
                    <td><small>${esc(formatDate(h.created_at))}</small></td>
                    <td><strong>${esc(h.file_name)}</strong></td>
                    <td>${esc(h.subject_name || '—')}</td>
                    <td>${esc(h.uploaded_by_name || '—')}</td>
                    <td><small>${esc(h.import_mode)} / ${esc(h.validation_mode)}</small></td>
                    <td>${h.total_rows} (<span style="color:var(--cuet-success)">${h.successful_rows}</span> / <span style="color:var(--cuet-danger)">${h.failed_rows}</span> / <span style="color:var(--cuet-warning)">${h.duplicate_rows}</span>)</td>
                    <td><span class="cuet-badge ${h.status === 'success' ? 'cuet-badge-success' : h.status === 'partial_success' ? 'cuet-badge-warning' : 'cuet-badge-danger'}">${esc(h.status)}</span></td>
                  </tr>
                `).join('') || '<tr><td colspan="7" style="text-align:center;color:var(--cuet-text-muted)">No Excel uploads recorded yet.</td></tr>'}
              </tbody>
            </table>
          </div>
        </div>
      `;

      const subjSel = container.querySelector('#xl-subject');
      const unitSel = container.querySelector('#xl-unit');
      const noUnitsWarn = container.querySelector('#xl-no-units-warn');
      const importModeSel = container.querySelector('#xl-import-mode');
      const warnBox = container.querySelector('#xl-replace-warn');
      const importBtn = container.querySelector('#xl-import-btn');
      const previewArea = container.querySelector('#xl-preview-area');

      subjSel.addEventListener('change', () => {
        unitSel.innerHTML = buildUnitOptions(subjSel.value);
        const hasUnits = units.some((u) => String(u.subject_id) === String(subjSel.value));
        if (noUnitsWarn) noUnitsWarn.classList.toggle('hidden', hasUnits);
      });

      importModeSel.addEventListener('change', () => {
        warnBox.classList.toggle('hidden', importModeSel.value !== 'replace_all');
      });

      container.querySelector('#btn-dl-template').addEventListener('click', () => {
        global.CUET_API.downloadWithAuth('/admin/mcq-excel/template', 'CUET_MCQ_Upload_Template.xlsx')
          .catch((e) => toast(e.message, 'error'));
      });

      const previewBtn = container.querySelector('#xl-preview-btn');
      previewBtn.addEventListener('click', async () => {
        const fileInput = container.querySelector('#xl-file-input');
        const file = fileInput.files && fileInput.files[0];
        if (!file) return toast('Please choose an Excel (.xlsx / .xls / .csv) file first.', 'error');
        if (previewBtn.disabled) return;
        previewBtn.disabled = true;
        const origPreviewHtml = previewBtn.innerHTML;
        previewBtn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Validating...';

        try {
          const b64 = await fileToBase64(file);
          state.excelSelectedFile = { file_name: file.name, file_base64: b64 };
          const res = await global.CUET_API.post('/admin/mcq-excel/preview', {
            subject_id: subjSel.value,
            target_unit_id: unitSel.value || null,
            import_mode: importModeSel.value,
            file_base64: b64
          });
          state.excelPreviewData = res;
          importBtn.classList.remove('hidden');

          previewArea.innerHTML = `
            <div class="cuet-alert ${res.failedCount + res.duplicateCount > 0 ? 'cuet-alert-warning' : 'cuet-alert-success'}" style="margin-bottom:12px;">
              <strong>Preview Summary (${esc(res.subject_name)}):</strong>
              Total Rows: <strong>${res.totalRows}</strong> &bull;
              Valid: <strong>${res.validCount}</strong> &bull;
              Invalid: <strong>${res.failedCount}</strong> &bull;
              Duplicates: <strong>${res.duplicateCount}</strong>
            </div>
            <div class="cuet-table-wrap" style="max-height:360px;">
              <table class="cuet-table">
                <thead><tr><th>Row</th><th>Status</th><th>Unit</th><th>Question</th><th>Ans</th><th>Notes / Error Reason</th></tr></thead>
                <tbody>
                  ${(res.previewRows || []).map((r) => `
                    <tr>
                      <td>${r.rowNumber}</td>
                      <td><span class="cuet-badge ${r.status === 'valid' ? 'cuet-badge-success' : r.status === 'duplicate' ? 'cuet-badge-warning' : 'cuet-badge-danger'}">${esc(r.status)}</span></td>
                      <td>${esc(r.unit_name || r.unit_input)}</td>
                      <td style="max-width:340px;">${esc(r.question_text)}</td>
                      <td>${esc(r.correct_option)}</td>
                      <td style="color:${r.status === 'valid' ? 'var(--cuet-text-muted)' : 'var(--cuet-danger)'}">${esc(r.reason || r.quick_note || 'OK')}</td>
                    </tr>
                  `).join('')}
                </tbody>
              </table>
            </div>
          `;
        } catch (err) {
          toast(err.message, 'error');
        } finally {
          previewBtn.disabled = false;
          previewBtn.innerHTML = origPreviewHtml;
        }
      });

      importBtn.addEventListener('click', async () => {
        if (!state.excelSelectedFile) return toast('Preview a file first.', 'error');
        const confirmReplace = container.querySelector('#xl-confirm-replace') ? container.querySelector('#xl-confirm-replace').checked : false;
        if (importModeSel.value === 'replace_all' && !confirmReplace) {
          return toast('Please check the Replace All confirmation box first.', 'error');
        }
        if (importBtn.disabled) return;
        importBtn.disabled = true;
        const origImpHtml = importBtn.innerHTML;
        importBtn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Importing...';
        try {
          const res = await global.CUET_API.post('/admin/mcq-excel/import', {
            subject_id: subjSel.value,
            target_unit_id: unitSel.value || null,
            import_mode: importModeSel.value,
            validation_mode: container.querySelector('#xl-val-mode').value,
            confirm_replace: confirmReplace,
            file_name: state.excelSelectedFile.file_name,
            file_base64: state.excelSelectedFile.file_base64
          });
          toast(`Imported ${res.importedCount} MCQs successfully.`, 'success');
          renderExcelUpload(container);
        } catch (err) {
          importBtn.disabled = false;
          importBtn.innerHTML = origImpHtml;
          toast(err.message, 'error');
          renderExcelUpload(container);
        }
      });
      }, isStillHere);
    } catch (err) {
      container.innerHTML = `<div class="cuet-alert cuet-alert-danger">${esc(err.message)}</div>`;
    }
  }

  // =========================================================================
  // 6. NOTES MANAGEMENT (PDF Upload & Text Notes Editor)
  // =========================================================================
  async function renderNotesManager(container, isStillHere) {
    try {
      await global.CUET_API.swrMany(['/admin/subjects', '/admin/units', '/admin/notes'], ([subjRes, unitRes, notesRes]) => {
      state.subjectsCache = subjRes.subjects || [];
      state.unitsCache = unitRes.units || [];
      const notes = notesRes.notes || [];

      container.innerHTML = `
        <div class="cuet-page-header">
          <div>
            <h1 class="cuet-page-title">Notes Management</h1>
            <p class="cuet-page-sub">Upload PDF notes or author formatted Text notes per Subject &amp; Unit.</p>
          </div>
          <div class="cuet-actions-row">
            <button type="button" class="cuet-btn cuet-btn-secondary" id="btn-add-text-note"><i class="fa-solid fa-align-left"></i> Create Text Note</button>
            <button type="button" class="cuet-btn cuet-btn-primary" id="btn-add-pdf-note"><i class="fa-solid fa-file-pdf"></i> Upload PDF Note</button>
          </div>
        </div>

        <div class="cuet-card">
          <div class="cuet-table-wrap">
            <table class="cuet-table">
              <thead><tr><th>Title</th><th>Type</th><th>Subject / Unit</th><th>Views / Downloads</th><th>Updated</th><th>Actions</th></tr></thead>
              <tbody>
                ${notes.map((n) => `
                  <tr>
                    <td><strong>${esc(n.title)}</strong>${n.pdf_filename ? '<br><small style="color:var(--cuet-text-muted)">' + esc(n.pdf_filename) + '</small>' : ''}</td>
                    <td><span class="cuet-badge ${n.note_type === 'pdf' ? 'cuet-badge-danger' : 'cuet-badge-info'}">${esc(n.note_type.toUpperCase())}</span></td>
                    <td>${esc(n.subject_name)}<br><small style="color:var(--cuet-text-muted)">Unit ${n.unit_number}: ${esc(n.unit_name)}</small></td>
                    <td>${n.total_views} views &bull; ${n.total_downloads} downloads</td>
                    <td><small>${esc(formatDate(n.updated_at))}</small></td>
                    <td>
                      <div class="cuet-actions-row">
                        <button type="button" class="cuet-btn cuet-btn-sm cuet-btn-secondary" data-edit-note="${n.id}"><i class="fa-solid fa-pen"></i> Edit</button>
                        <button type="button" class="cuet-btn cuet-btn-sm cuet-btn-danger" data-del-note="${n.id}"><i class="fa-solid fa-trash"></i></button>
                      </div>
                    </td>
                  </tr>
                `).join('') || '<tr><td colspan="6" style="text-align:center;color:var(--cuet-text-muted)">No notes uploaded yet.</td></tr>'}
              </tbody>
            </table>
          </div>
        </div>
      `;

      container.querySelector('#btn-add-text-note').addEventListener('click', () => openNoteModal('text', null, () => renderNotesManager(container)));
      container.querySelector('#btn-add-pdf-note').addEventListener('click', () => openNoteModal('pdf', null, () => renderNotesManager(container)));
      container.querySelectorAll('[data-edit-note]').forEach((b) => {
        b.addEventListener('click', async () => {
          const detail = await global.CUET_API.get(`/admin/notes/${b.getAttribute('data-edit-note')}`);
          openNoteModal(detail.note.note_type, detail.note, () => renderNotesManager(container));
        });
      });
      container.querySelectorAll('[data-del-note]').forEach((b) => {
        b.addEventListener('click', async () => {
          if (!confirm('Delete this study note?')) return;
          await global.CUET_API.del(`/admin/notes/${b.getAttribute('data-del-note')}`);
          toast('Note deleted.', 'success');
          renderNotesManager(container);
        });
      });
      }, isStillHere);
    } catch (err) {
      container.innerHTML = `<div class="cuet-alert cuet-alert-danger">${esc(err.message)}</div>`;
    }
  }

  function openNoteModal(noteType, existing, onSaved) {
    const isEdit = Boolean(existing);
    const subjId = existing ? existing.subject_id : (state.subjectsCache[0] && state.subjectsCache[0].id) || '';
    const buildUnitOpts = (sid, uid) => state.unitsCache
      .filter((u) => String(u.subject_id) === String(sid))
      .map((u) => `<option value="${u.id}" ${String(u.id) === String(uid) ? 'selected' : ''}>Unit ${u.unit_number}: ${esc(u.name)}</option>`)
      .join('');

    openModal(isEdit ? `Edit ${noteType.toUpperCase()} Note` : `Add ${noteType.toUpperCase()} Note`, `
      <form id="cuet-note-form" class="cuet-form">
        <div class="cuet-field"><label>Note Title *</label><input class="cuet-input" name="title" required value="${esc(existing ? existing.title : '')}" /></div>
        <div class="cuet-grid-2">
          <div class="cuet-field">
            <label>Subject *</label>
            <select class="cuet-select" name="subject_id" id="note-subj-sel" required>
              ${state.subjectsCache.map((s) => `<option value="${s.id}" ${String(s.id) === String(subjId) ? 'selected' : ''}>${esc(s.name)}</option>`).join('')}
            </select>
          </div>
          <div class="cuet-field">
            <label>Unit *</label>
            <select class="cuet-select" name="unit_id" id="note-unit-sel" required>
              ${buildUnitOpts(subjId, existing ? existing.unit_id : '')}
            </select>
          </div>
        </div>
        ${noteType === 'pdf' ? `
          <div class="cuet-field">
            <label>${isEdit ? 'Replace PDF File (Optional)' : 'Select PDF File *'}</label>
            <input type="file" id="note-pdf-file" accept=".pdf,application/pdf" class="cuet-input" ${isEdit ? '' : 'required'} />
          </div>
        ` : `
          <div class="cuet-field">
            <label>Text Note Content (Supports HTML formatting) *</label>
            <div class="cuet-actions-row" style="margin-bottom:6px;">
              <button type="button" class="cuet-btn cuet-btn-sm cuet-btn-secondary" data-fmt="h3">Heading</button>
              <button type="button" class="cuet-btn cuet-btn-sm cuet-btn-secondary" data-fmt="strong">Bold</button>
              <button type="button" class="cuet-btn cuet-btn-sm cuet-btn-secondary" data-fmt="ul">Bullet List</button>
            </div>
            <textarea id="note-text-area" class="cuet-textarea" name="content_html" rows="9" required>${esc(existing ? existing.content_html : '')}</textarea>
          </div>
        `}
        <div class="cuet-actions-row" style="justify-content:flex-end;">
          <button type="button" class="cuet-btn cuet-btn-secondary" id="note-cancel">Cancel</button>
          <button type="submit" class="cuet-btn cuet-btn-primary">${isEdit ? 'Update Note' : 'Save Note'}</button>
        </div>
      </form>
    `, 680);

    const sEl = document.getElementById('note-subj-sel');
    const uEl = document.getElementById('note-unit-sel');
    sEl.addEventListener('change', () => { uEl.innerHTML = buildUnitOpts(sEl.value, ''); });
    document.getElementById('note-cancel').addEventListener('click', closeModal);

    document.querySelectorAll('[data-fmt]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const ta = document.getElementById('note-text-area');
        const tag = btn.getAttribute('data-fmt');
        const insert = tag === 'ul' ? '\n<ul>\n  <li>Key point 1</li>\n  <li>Key point 2</li>\n</ul>\n' : `<${tag}>Text here</${tag}>`;
        ta.value += insert;
      });
    });

    document.getElementById('cuet-note-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      const body = {
        subject_id: fd.get('subject_id'),
        unit_id: fd.get('unit_id'),
        title: fd.get('title'),
        note_type: noteType
      };
      try {
        if (noteType === 'pdf') {
          const fEl = document.getElementById('note-pdf-file');
          if (fEl.files && fEl.files[0]) {
            body.pdf_filename = fEl.files[0].name;
            body.pdf_data_base64 = await fileToBase64(fEl.files[0]);
          }
        } else {
          body.content_html = fd.get('content_html');
        }
        if (isEdit) await global.CUET_API.put(`/admin/notes/${existing.id}`, body);
        else await global.CUET_API.post('/admin/notes', body);
        toast('Note saved.', 'success');
        closeModal();
        onSaved();
      } catch (err) { toast(err.message, 'error'); }
    });
  }

  // =========================================================================
  // 7. MOCK TESTS CONFIGURATION
  // =========================================================================
  async function renderMockTestsManager(container, isStillHere) {
    try {
      await global.CUET_API.swrMany(['/admin/subjects', '/admin/mock-tests'], ([subjRes, mtRes]) => {
      state.subjectsCache = subjRes.subjects || [];
      const tests = mtRes.mockTests || [];

      container.innerHTML = `
        <div class="cuet-page-header">
          <div>
            <h1 class="cuet-page-title">Mock Tests Configuration</h1>
            <p class="cuet-page-sub">Subject-wide random mock tests across all enabled units. Graceful adjustment when question count exceeds pool.</p>
          </div>
          <button type="button" class="cuet-btn cuet-btn-primary" id="btn-add-mock"><i class="fa-solid fa-plus"></i> Create Mock Test</button>
        </div>

        <div class="cuet-card">
          <div class="cuet-table-wrap">
            <table class="cuet-table">
              <thead><tr><th>Test Name</th><th>Subject</th><th>Questions (Configured / Pool)</th><th>Marking Scheme</th><th>Timing</th><th>Randomization</th><th>Availability</th><th>Attempts</th><th>Actions</th></tr></thead>
              <tbody>
                ${tests.map((t) => {
                  const pos = Number(t.marks_per_correct != null ? t.marks_per_correct : 1);
                  const neg = Number(t.negative_marks_per_wrong != null ? t.negative_marks_per_wrong : 0);
                  return `
                  <tr>
                    <td><strong>${esc(t.name)}</strong></td>
                    <td>${esc(t.subject_name)}</td>
                    <td>${t.question_count} <small style="color:var(--cuet-text-muted)">(${t.available_questions} active)</small></td>
                    <td><span class="cuet-badge cuet-badge-info">+${pos} / ${neg > 0 ? '-' + neg : '0'}</span></td>
                    <td>${t.is_timed ? `${t.time_limit_minutes} mins (${t.auto_submit_on_timeout ? 'Auto-submit' : 'Manual submit'})` : 'Unlimited'}</td>
                    <td><small>${t.randomize_questions ? 'Rand Q' : 'Ordered Q'} &bull; ${t.randomize_options ? 'Rand Opt' : 'Ordered Opt'}</small></td>
                    <td><span class="cuet-badge ${t.is_available ? 'cuet-badge-success' : 'cuet-badge-muted'}">${t.is_available ? 'Available' : 'Hidden'}</span></td>
                    <td>${t.attempts_count}</td>
                    <td>
                      <div class="cuet-actions-row">
                        <button type="button" class="cuet-btn cuet-btn-sm cuet-btn-secondary" data-edit-mt="${t.id}"><i class="fa-solid fa-pen"></i></button>
                        <button type="button" class="cuet-btn cuet-btn-sm cuet-btn-danger" data-del-mt="${t.id}"><i class="fa-solid fa-trash"></i></button>
                      </div>
                    </td>
                  </tr>`;
                }).join('') || '<tr><td colspan="9" style="text-align:center;color:var(--cuet-text-muted)">No mock tests configured yet.</td></tr>'}
              </tbody>
            </table>
          </div>
        </div>
      `;

      container.querySelector('#btn-add-mock').addEventListener('click', () => openMockTestModal(null, () => renderMockTestsManager(container)));
      container.querySelectorAll('[data-edit-mt]').forEach((b) => {
        b.addEventListener('click', () => {
          const t = tests.find((x) => x.id === Number(b.getAttribute('data-edit-mt')));
          openMockTestModal(t, () => renderMockTestsManager(container));
        });
      });
      container.querySelectorAll('[data-del-mt]').forEach((b) => {
        b.addEventListener('click', async () => {
          if (!confirm('Delete this Mock Test configuration?')) return;
          await global.CUET_API.del(`/admin/mock-tests/${b.getAttribute('data-del-mt')}`);
          toast('Mock test deleted.', 'success');
          renderMockTestsManager(container);
        });
      });
      }, isStillHere);
    } catch (err) {
      container.innerHTML = `<div class="cuet-alert cuet-alert-danger">${esc(err.message)}</div>`;
    }
  }

  function openMockTestModal(mt, onSaved) {
    const isEdit = Boolean(mt);
    openModal(isEdit ? `Edit Mock Test: ${mt.name}` : 'Create Mock Test', `
      <form id="cuet-mt-form" class="cuet-form">
        <div class="cuet-field"><label>Test Name *</label><input class="cuet-input" name="name" required value="${esc(mt ? mt.name : '')}" /></div>
        <div class="cuet-grid-2">
          <div class="cuet-field">
            <label>Subject *</label>
            <select class="cuet-select" name="subject_id" required>
              ${state.subjectsCache.map((s) => `<option value="${s.id}" ${mt && mt.subject_id === s.id ? 'selected' : ''}>${esc(s.name)}</option>`).join('')}
            </select>
          </div>
          <div class="cuet-field"><label>Number of Questions *</label><input class="cuet-input" type="number" min="1" name="question_count" required value="${esc(mt ? mt.question_count : '25')}" /></div>
        </div>
        <div class="cuet-grid-2">
          <div class="cuet-field"><label>Marks for Each Correct Answer *</label><input class="cuet-input" type="number" step="0.01" min="0.01" name="marks_per_correct" required value="${esc(mt && mt.marks_per_correct != null ? mt.marks_per_correct : '1')}" /></div>
          <div class="cuet-field"><label>Negative Marks per Wrong Answer (0 for none)</label><input class="cuet-input" type="number" step="0.01" min="0" name="negative_marks_per_wrong" required value="${esc(mt && mt.negative_marks_per_wrong != null ? mt.negative_marks_per_wrong : '0')}" /></div>
        </div>
        <div class="cuet-grid-2">
          <div class="cuet-field">
            <label>Timer Mode</label>
            <select class="cuet-select" name="is_timed" id="mt-is-timed">
              <option value="true" ${!mt || mt.is_timed ? 'selected' : ''}>Timed Mode</option>
              <option value="false" ${mt && !mt.is_timed ? 'selected' : ''}>Unlimited Time</option>
            </select>
          </div>
          <div class="cuet-field"><label>Time Limit (Minutes)</label><input class="cuet-input" type="number" min="1" name="time_limit_minutes" id="mt-minutes" value="${esc(mt ? mt.time_limit_minutes : '30')}" /></div>
        </div>
        <div class="cuet-grid-2">
          <label class="cuet-checkbox-row"><input type="checkbox" name="randomize_questions" ${!mt || mt.randomize_questions ? 'checked' : ''} /><span>Randomize Question Order</span></label>
          <label class="cuet-checkbox-row"><input type="checkbox" name="randomize_options" ${!mt || mt.randomize_options ? 'checked' : ''} /><span>Randomize Option Order (A-D)</span></label>
          <label class="cuet-checkbox-row"><input type="checkbox" name="auto_submit_on_timeout" ${!mt || mt.auto_submit_on_timeout ? 'checked' : ''} /><span>Auto-submit when time expires</span></label>
          <label class="cuet-checkbox-row"><input type="checkbox" name="is_available" ${!mt || mt.is_available ? 'checked' : ''} /><span>Available to Students</span></label>
        </div>
        <div class="cuet-actions-row" style="justify-content:flex-end;">
          <button type="button" class="cuet-btn cuet-btn-secondary" id="mt-cancel">Cancel</button>
          <button type="submit" class="cuet-btn cuet-btn-primary">${isEdit ? 'Save Mock Test' : 'Create Mock Test'}</button>
        </div>
      </form>
    `);

    const timedEl = document.getElementById('mt-is-timed');
    const minEl = document.getElementById('mt-minutes');
    const syncTime = () => { minEl.disabled = timedEl.value === 'false'; };
    timedEl.addEventListener('change', syncTime);
    syncTime();

    document.getElementById('mt-cancel').addEventListener('click', closeModal);
    document.getElementById('cuet-mt-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const form = e.target;
      const fd = new FormData(form);
      const body = {
        name: fd.get('name'),
        subject_id: Number(fd.get('subject_id')),
        question_count: Number(fd.get('question_count')),
        marks_per_correct: Number(fd.get('marks_per_correct') || 1),
        negative_marks_per_wrong: Number(fd.get('negative_marks_per_wrong') || 0),
        is_timed: fd.get('is_timed') === 'true',
        time_limit_minutes: Number(fd.get('time_limit_minutes') || 0),
        randomize_questions: form.querySelector('[name="randomize_questions"]').checked,
        randomize_options: form.querySelector('[name="randomize_options"]').checked,
        auto_submit_on_timeout: form.querySelector('[name="auto_submit_on_timeout"]').checked,
        is_available: form.querySelector('[name="is_available"]').checked
      };
      try {
        if (isEdit) await global.CUET_API.put(`/admin/mock-tests/${mt.id}`, body);
        else await global.CUET_API.post('/admin/mock-tests', body);
        toast('Mock test configuration saved.', 'success');
        closeModal();
        onSaved();
      } catch (err) { toast(err.message, 'error'); }
    });
  }

  // =========================================================================
  // 8. STUDENT PERFORMANCE, REPORTS, EXCEL/PDF EXPORT & PROGRESS RESET
  // =========================================================================
  async function renderReportsAndReset(container, isStillHere) {
    try {
      const f = state.reportsFilter;
      const params = new URLSearchParams();
      Object.entries(f).forEach(([k, v]) => { if (v) params.set(k, v); });

      await global.CUET_API.swrMany(
        ['/admin/students', '/admin/subjects', '/admin/units', '/admin/reports?' + params.toString()],
        ([studRes, subjRes, unitRes, repRes]) => {
      state.studentsCache = studRes.students || [];
      state.subjectsCache = subjRes.subjects || [];
      state.unitsCache = unitRes.units || [];

      container.innerHTML = `
        <div class="cuet-page-header">
          <div>
            <h1 class="cuet-page-title">Student Performance &amp; Reports</h1>
            <p class="cuet-page-sub">Filter analytics across students, subjects, units, and dates, export reports, or reset progress.</p>
          </div>
          <div class="cuet-actions-row">
            <button type="button" class="cuet-btn cuet-btn-secondary" id="rep-export-xl"><i class="fa-solid fa-file-excel"></i> Export Excel</button>
            <button type="button" class="cuet-btn cuet-btn-accent" id="rep-export-pdf"><i class="fa-solid fa-file-pdf"></i> Export PDF</button>
            <button type="button" class="cuet-btn cuet-btn-warning" id="rep-open-reset"><i class="fa-solid fa-rotate-left"></i> Reset Student Progress</button>
          </div>
        </div>

        <div class="cuet-card">
          <div class="cuet-grid-3" style="margin-bottom:12px;">
            <select id="rf-stud" class="cuet-select">
              <option value="">All Students</option>
              ${state.studentsCache.map((s) => `<option value="${s.id}" ${String(f.student_id) === String(s.id) ? 'selected' : ''}>${esc(s.full_name)} (@${esc(s.username)})</option>`).join('')}
            </select>
            <select id="rf-subj" class="cuet-select">
              <option value="">All Subjects</option>
              ${state.subjectsCache.map((s) => `<option value="${s.id}" ${String(f.subject_id) === String(s.id) ? 'selected' : ''}>${esc(s.name)}</option>`).join('')}
            </select>
            <select id="rf-unit" class="cuet-select">
              <option value="">All Units</option>
              ${state.unitsCache.map((u) => `<option value="${u.id}" ${String(f.unit_id) === String(u.id) ? 'selected' : ''}>${esc(u.subject_name)} - U${u.unit_number}: ${esc(u.name)}</option>`).join('')}
            </select>
          </div>
          <div class="cuet-actions-row">
            <input type="date" id="rf-from" class="cuet-input" style="max-width:170px;" value="${esc(f.date_from)}" />
            <input type="date" id="rf-to" class="cuet-input" style="max-width:170px;" value="${esc(f.date_to)}" />
            <button type="button" class="cuet-btn cuet-btn-primary" id="rf-apply">Apply Filters</button>
            <button type="button" class="cuet-btn cuet-btn-secondary" id="rf-clear">Clear</button>
          </div>
        </div>

        <div class="cuet-card">
          <div class="cuet-card-header"><h2 class="cuet-card-title">Individual Student Breakdown</h2></div>
          <div class="cuet-table-wrap">
            <table class="cuet-table">
              <thead><tr><th>Student</th><th>Status</th><th>Practice MCQs</th><th>Accuracy</th><th>Mastered MCQs</th><th>Mocks</th><th>Avg Mock %</th></tr></thead>
              <tbody>
                ${(repRes.students || []).map((st) => {
                  const acc = st.total_mcq_attempts > 0 ? ((st.correct_mcq_attempts / st.total_mcq_attempts) * 100).toFixed(1) : '0.0';
                  return `<tr>
                    <td><strong>${esc(st.full_name)}</strong><br><small style="color:var(--cuet-text-muted)">@${esc(st.username)}</small></td>
                    <td><span class="cuet-badge ${st.status === 'active' ? 'cuet-badge-success' : 'cuet-badge-danger'}">${esc(st.status)}</span></td>
                    <td>${st.correct_mcq_attempts} / ${st.total_mcq_attempts}</td>
                    <td>${acc}%</td>
                    <td>${st.mastered_questions}</td>
                    <td>${st.total_mock_tests}</td>
                    <td>${st.avg_mock_accuracy}%</td>
                  </tr>`;
                }).join('') || '<tr><td colspan="7" style="text-align:center;">No records found.</td></tr>'}
              </tbody>
            </table>
          </div>
        </div>

        <div class="cuet-grid-2">
          <div class="cuet-card">
            <div class="cuet-card-header"><h2 class="cuet-card-title">Unit-wise Performance</h2></div>
            <div class="cuet-table-wrap">
              <table class="cuet-table">
                <thead><tr><th>Subject / Unit</th><th>Active MCQs</th><th>Attempts</th><th>Mastered</th></tr></thead>
                <tbody>
                  ${(repRes.unitPerformance || []).map((u) => `
                    <tr>
                      <td><strong>${esc(u.subject_name)}</strong><br><small>Unit ${u.unit_number}: ${esc(u.unit_name)}</small></td>
                      <td>${u.total_questions}</td>
                      <td>${u.correct_count} / ${u.attempts_count}</td>
                      <td>${u.mastered_count}</td>
                    </tr>
                  `).join('') || '<tr><td colspan="4" style="text-align:center;">No units found.</td></tr>'}
                </tbody>
              </table>
            </div>
          </div>

          <div class="cuet-card">
            <div class="cuet-card-header"><h2 class="cuet-card-title">Mock Test History</h2></div>
            <div class="cuet-table-wrap">
              <table class="cuet-table">
                <thead><tr><th>Student</th><th>Test</th><th>Score</th><th>Accuracy</th></tr></thead>
                <tbody>
                  ${(repRes.mockHistory || []).map((m) => `
                    <tr>
                      <td>${esc(m.student_name)}</td>
                      <td><strong>${esc(m.test_name)}</strong><br><small>${esc(m.subject_name || '')}</small></td>
                      <td>${Number(Number(m.score || 0).toFixed(2))} / ${Number(Number(m.total_possible_marks || m.total_questions || 0).toFixed(2))}</td>
                      <td><span class="cuet-badge cuet-badge-info">${m.accuracy}%</span></td>
                    </tr>
                  `).join('') || '<tr><td colspan="4" style="text-align:center;">No mock tests completed yet.</td></tr>'}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      `;

      container.querySelector('#rf-apply').addEventListener('click', () => {
        state.reportsFilter.student_id = container.querySelector('#rf-stud').value;
        state.reportsFilter.subject_id = container.querySelector('#rf-subj').value;
        state.reportsFilter.unit_id = container.querySelector('#rf-unit').value;
        state.reportsFilter.date_from = container.querySelector('#rf-from').value;
        state.reportsFilter.date_to = container.querySelector('#rf-to').value;
        renderReportsAndReset(container);
      });
      container.querySelector('#rf-clear').addEventListener('click', () => {
        state.reportsFilter = { student_id: '', subject_id: '', unit_id: '', date_from: '', date_to: '', activity_type: '' };
        renderReportsAndReset(container);
      });
      container.querySelector('#rep-export-xl').addEventListener('click', () => {
        global.CUET_API.downloadWithAuth('/admin/reports/export/excel?' + params.toString(), 'CUET_Report.xlsx')
          .catch((e) => toast(e.message, 'error'));
      });
      container.querySelector('#rep-export-pdf').addEventListener('click', () => {
        global.CUET_API.downloadWithAuth('/admin/reports/export/pdf?' + params.toString(), 'CUET_Report.pdf')
          .catch((e) => toast(e.message, 'error'));
      });
      container.querySelector('#rep-open-reset').addEventListener('click', () => openProgressResetModal(() => renderReportsAndReset(container)));
      }, isStillHere);
    } catch (err) {
      container.innerHTML = `<div class="cuet-alert cuet-alert-danger">${esc(err.message)}</div>`;
    }
  }

  function openProgressResetModal(onDone) {
    openModal('Reset Student Learning Progress', `
      <form id="cuet-reset-form" class="cuet-form">
        <div class="cuet-alert cuet-alert-warning">
          <strong>Audit Warning:</strong> Progress reset permanently deletes selected progress records for only the chosen student and is recorded in the Admin Audit Log.
        </div>
        <div class="cuet-field">
          <label>Select Student *</label>
          <select class="cuet-select" name="student_id" required>
            <option value="">-- Choose Student --</option>
            ${state.studentsCache.map((s) => `<option value="${s.id}">${esc(s.full_name)} (@${esc(s.username)})</option>`).join('')}
          </select>
        </div>
        <div class="cuet-field">
          <label>Reset Mode *</label>
          <select class="cuet-select" name="reset_type" id="reset-type-sel">
            <option value="full">Full Reset (All Progress, Units, Practice History &amp; Mock History)</option>
            <option value="selective">Selective Reset (Choose specific sections)</option>
          </select>
        </div>
        <div id="reset-selective-box" class="hidden" style="padding:12px;border:1px solid var(--cuet-border);border-radius:10px;display:flex;flex-direction:column;gap:10px;">
          <div class="cuet-field"><label>Selected Subject Progress (Optional)</label><select class="cuet-select" name="subject_id"><option value="">None</option>${state.subjectsCache.map((s) => `<option value="${s.id}">${esc(s.name)}</option>`).join('')}</select></div>
          <div class="cuet-field"><label>Selected Unit Progress (Optional)</label><select class="cuet-select" name="unit_id"><option value="">None</option>${state.unitsCache.map((u) => `<option value="${u.id}">${esc(u.subject_name)} - U${u.unit_number}: ${esc(u.name)}</option>`).join('')}</select></div>
          <label class="cuet-checkbox-row"><input type="checkbox" name="reset_practice" /><span>Reset All MCQ Practice History</span></label>
          <label class="cuet-checkbox-row"><input type="checkbox" name="reset_mock_tests" /><span>Reset All Mock Test History</span></label>
        </div>
        <label class="cuet-checkbox-row"><input type="checkbox" id="reset-confirm-cb" required /><span>I confirm I want to permanently reset the selected student progress.</span></label>
        <div class="cuet-actions-row" style="justify-content:flex-end;">
          <button type="button" class="cuet-btn cuet-btn-secondary" id="reset-cancel">Cancel</button>
          <button type="submit" class="cuet-btn cuet-btn-danger">Execute Progress Reset</button>
        </div>
      </form>
    `);

    const typeSel = document.getElementById('reset-type-sel');
    const selBox = document.getElementById('reset-selective-box');
    const syncBox = () => selBox.classList.toggle('hidden', typeSel.value !== 'selective');
    typeSel.addEventListener('change', syncBox);
    syncBox();

    document.getElementById('reset-cancel').addEventListener('click', closeModal);
    document.getElementById('cuet-reset-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const form = e.target;
      const fd = new FormData(form);
      const sid = fd.get('student_id');
      if (!sid) return toast('Select a student.', 'error');
      try {
        const res = await global.CUET_API.post(`/admin/students/${sid}/reset-progress`, {
          reset_type: fd.get('reset_type'),
          subject_id: fd.get('subject_id') || null,
          unit_id: fd.get('unit_id') || null,
          reset_practice: form.querySelector('[name="reset_practice"]').checked,
          reset_mock_tests: form.querySelector('[name="reset_mock_tests"]').checked,
          confirm: document.getElementById('reset-confirm-cb').checked
        });
        toast(res.message || 'Progress reset complete.', 'success');
        closeModal();
        onDone();
      } catch (err) { toast(err.message, 'error'); }
    });
  }

  // =========================================================================
  // 9. ACTIVITY & APPEND-ONLY AUDIT LOGS
  // =========================================================================
  async function renderLogs(container, isStillHere) {
    try {
      await global.CUET_API.swrMany(['/admin/student-logs', '/admin/audit-logs'], ([studLogs, auditLogs]) => {

      const draw = (search = '') => {
        const q = search.toLowerCase();
        const isAudit = state.logsTab === 'audit';
        const rows = isAudit
          ? (auditLogs.logs || []).filter((l) => !q || (l.admin_username + ' ' + l.action_type + ' ' + l.affected_record).toLowerCase().includes(q))
          : (studLogs.logs || []).filter((l) => !q || (l.student_name + ' ' + l.username + ' ' + l.activity_type).toLowerCase().includes(q));

        container.innerHTML = `
          <div class="cuet-page-header">
            <div>
              <h1 class="cuet-page-title">Activity &amp; Audit Logs</h1>
              <p class="cuet-page-sub">Immutable admin audit trail and complete student learning activity records.</p>
            </div>
            <div class="cuet-actions-row">
              <button type="button" class="cuet-btn ${!isAudit ? 'cuet-btn-primary' : 'cuet-btn-secondary'}" id="tab-stud-logs">Student Activity Logs</button>
              <button type="button" class="cuet-btn ${isAudit ? 'cuet-btn-primary' : 'cuet-btn-secondary'}" id="tab-audit-logs">Admin Audit Logs</button>
            </div>
          </div>

          <div class="cuet-card">
            <div style="margin-bottom:14px;">
              <input type="search" id="logs-search" class="cuet-input" style="max-width:340px;" placeholder="Filter logs..." value="${esc(search)}" />
            </div>
            <div class="cuet-table-wrap">
              ${isAudit ? `
                <table class="cuet-table">
                  <thead><tr><th>Date &amp; Time</th><th>Admin</th><th>Source</th><th>Action</th><th>Affected Record</th><th>Details</th></tr></thead>
                  <tbody>
                    ${rows.map((l) => `
                      <tr>
                        <td><small>${esc(formatDate(l.created_at))}</small></td>
                        <td><strong>@${esc(l.admin_username)}</strong></td>
                        <td><span class="cuet-badge cuet-badge-muted">${esc(l.admin_source)}</span></td>
                        <td><span class="cuet-badge cuet-badge-info">${esc(l.action_type)}</span></td>
                        <td>${esc(l.affected_record)}</td>
                        <td><small>${esc(JSON.stringify(l.new_value || l.previous_value || {}).slice(0, 120))}</small></td>
                      </tr>
                    `).join('') || '<tr><td colspan="6" style="text-align:center;">No audit logs found.</td></tr>'}
                  </tbody>
                </table>
              ` : `
                <table class="cuet-table">
                  <thead><tr><th>Date &amp; Time</th><th>Student</th><th>Activity</th><th>Subject / Unit</th><th>Details</th></tr></thead>
                  <tbody>
                    ${rows.map((l) => `
                      <tr>
                        <td><small>${esc(formatDate(l.created_at))}</small></td>
                        <td><strong>${esc(l.student_name)}</strong> <small>(@${esc(l.username)})</small></td>
                        <td><span class="cuet-badge cuet-badge-info">${esc(l.activity_type)}</span></td>
                        <td>${esc(l.subject_name || '—')}${l.unit_name ? ' / ' + esc(l.unit_name) : ''}</td>
                        <td><small>${esc(JSON.stringify(l.details || {}).slice(0, 120))}</small></td>
                      </tr>
                    `).join('') || '<tr><td colspan="5" style="text-align:center;">No student logs found.</td></tr>'}
                  </tbody>
                </table>
              `}
            </div>
          </div>
        `;

        container.querySelector('#tab-stud-logs').addEventListener('click', () => { state.logsTab = 'student'; draw(container.querySelector('#logs-search').value); });
        container.querySelector('#tab-audit-logs').addEventListener('click', () => { state.logsTab = 'audit'; draw(container.querySelector('#logs-search').value); });
        const sIn = container.querySelector('#logs-search');
        sIn.addEventListener('input', () => draw(sIn.value));
      };

      draw();
      }, isStillHere);
    } catch (err) {
      container.innerHTML = `<div class="cuet-alert cuet-alert-danger">${esc(err.message)}</div>`;
    }
  }

  global.CUET_ADMIN = { renderAdminView };
})(window);
