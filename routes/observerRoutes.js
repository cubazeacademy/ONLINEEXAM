const express = require('express');
const router = express.Router();
const db = require('../db');
const { getCache, setCache, invalidateCache } = require('../lib/cache');
const { requireRoles } = require('../lib/auth');
const {
  STANDARD_PERIOD_TIMES,
  logObserverAction,
  getDepartmentAssignedClasses,
  getDepartmentSelectionStatus,
  getDepartmentObserverSettings,
  getDepartmentObserverLeader
} = require('../services/teachingService');

// Enforce admin/super_admin on /api/observer/* management routes
router.use('/api/observer', requireRoles('admin', 'super_admin', 'department_leader'));

router.get('/api/observer/settings', async (req, res) => {
  try {
    const deptId = req.query.department_id ? parseInt(req.query.department_id) : 1;

    const [settings, leader, dept, selectionStatus, assignedClasses, activeTeachers, latestGen] = await Promise.all([
      getDepartmentObserverSettings(deptId),
      getDepartmentObserverLeader(deptId),
      db.get(`SELECT id, name, code, active_days FROM departments WHERE id = $1`, [deptId]),
      getDepartmentSelectionStatus(deptId),
      getDepartmentAssignedClasses(deptId),
      db.all(`SELECT id, full_name, username, phone FROM users WHERE role = 'teacher' AND department_id = $1 AND COALESCE(is_active, true) = true ORDER BY full_name ASC`, [deptId]),
      db.get(`SELECT * FROM observer_generation WHERE department_id = $1 ORDER BY generation_version DESC, id DESC LIMIT 1`, [deptId])
    ]);

    const isSelectionLocked = Boolean(selectionStatus && selectionStatus.isLocked);
    const isObserverLocked = Boolean(latestGen && latestGen.status === 'locked');
    const classesCount = assignedClasses.length;
    const observersPerClass = settings ? (settings.observers_per_class || 2) : 2;
    const requiredPerPeriod = classesCount * observersPerClass;

    res.json({
      department_id: deptId,
      department_name: dept ? dept.name : 'MEDIA',
      department_code: dept ? dept.code : 'MEDIA',
      active_days: (dept && dept.active_days) || 'Sunday,Monday,Tuesday,Wednesday,Thursday,Friday,Saturday',
      settings,
      leader: leader || null,
      is_selection_locked: isSelectionLocked,
      is_observer_locked: isObserverLocked,
      observer_status: isObserverLocked ? 'LOCKED' : (latestGen ? 'DRAFT_GENERATED' : 'READY'),
      generation: latestGen || null,
      stats: {
        assigned_classes_count: classesCount,
        active_teachers_count: activeTeachers.length,
        observers_per_class: observersPerClass,
        required_observers_per_period: requiredPerPeriod,
        active_duty_per_period: classesCount + requiredPerPeriod,
        standby_free_teachers: Math.max(0, activeTeachers.length - (classesCount + requiredPerPeriod))
      },
      assigned_classes: assignedClasses,
      teachers: activeTeachers
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 8.2 POST Save Observer Settings
router.post('/api/observer/settings', async (req, res) => {
  const {
    department_id,
    enabled,
    observers_per_class,
    current_period_exclusion,
    next_period_exclusion,
    balanced_allocation,
    random_allocation,
    leader_required,
    admin_id,
    admin_name
  } = req.body;

  const deptId = department_id ? parseInt(department_id) : 1;

  try {
    const existing = await db.get(`SELECT id FROM observer_settings WHERE department_id = $1`, [deptId]);
    const numObs = observers_per_class ? parseInt(observers_per_class) : 2;

    if (existing) {
      await db.run(`
        UPDATE observer_settings
        SET enabled = $1, observers_per_class = $2, current_period_exclusion = $3,
            next_period_exclusion = $4, balanced_allocation = $5, random_allocation = $6,
            leader_required = $7, updated_at = CURRENT_TIMESTAMP
        WHERE id = $8
      `, [
        enabled !== undefined ? Boolean(enabled) : true,
        numObs,
        current_period_exclusion !== undefined ? Boolean(current_period_exclusion) : true,
        next_period_exclusion !== undefined ? Boolean(next_period_exclusion) : true,
        balanced_allocation !== undefined ? Boolean(balanced_allocation) : true,
        random_allocation !== undefined ? Boolean(random_allocation) : true,
        leader_required !== undefined ? Boolean(leader_required) : true,
        existing.id
      ]);
    } else {
      await db.run(`
        INSERT INTO observer_settings (department_id, enabled, observers_per_class, current_period_exclusion, next_period_exclusion, balanced_allocation, random_allocation, leader_required)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
      `, [
        deptId,
        enabled !== undefined ? Boolean(enabled) : true,
        numObs,
        current_period_exclusion !== undefined ? Boolean(current_period_exclusion) : true,
        next_period_exclusion !== undefined ? Boolean(next_period_exclusion) : true,
        balanced_allocation !== undefined ? Boolean(balanced_allocation) : true,
        random_allocation !== undefined ? Boolean(random_allocation) : true,
        leader_required !== undefined ? Boolean(leader_required) : true
      ]);
    }

    invalidateCache(`dept_obs_settings_${deptId}`);
    await logObserverAction(admin_id, admin_name || 'Admin', `Updated Observer Settings for Dept #${deptId}`, req.body, deptId);

    res.json({ message: 'Observer settings updated successfully' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 8.3 GET/POST Department Observer Leader
router.get('/api/observer/leader', async (req, res) => {
  try {
    const deptId = req.query.department_id ? parseInt(req.query.department_id) : 1;
    const leader = await getDepartmentObserverLeader(deptId);
    res.json(leader || null);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/api/observer/leader', async (req, res) => {
  const { department_id, teacher_id, admin_id, admin_name } = req.body;
  const deptId = department_id ? parseInt(department_id) : 1;
  const teacherId = teacher_id ? parseInt(teacher_id) : null;

  if (!teacherId) {
    return res.status(400).json({ error: 'Please select a valid teacher to assign as Department Leader.' });
  }

  try {
    // Check if observer schedule is locked
    const latestGen = await db.get(`SELECT status FROM observer_generation WHERE department_id = $1 ORDER BY generation_version DESC, id DESC LIMIT 1`, [deptId]);
    if (latestGen && latestGen.status === 'locked') {
      return res.status(403).json({ error: 'Observer Schedule is currently LOCKED. Please unlock the Observer Schedule before changing the Leader.' });
    }

    const teacher = await db.get(`SELECT id, full_name, department_id, is_active FROM users WHERE id = $1 AND role = 'teacher'`, [teacherId]);
    if (!teacher || teacher.is_active === false) {
      return res.status(400).json({ error: 'Selected teacher is inactive or invalid.' });
    }
    if (teacher.department_id !== deptId) {
      return res.status(400).json({ error: 'Selected teacher does not belong to this department.' });
    }

    const existing = await db.get(`SELECT id FROM department_observer_leaders WHERE department_id = $1`, [deptId]);
    if (existing) {
      await db.run(`
        UPDATE department_observer_leaders
        SET teacher_id = $1, status = 'active', selected_by = $2, selected_at = CURRENT_TIMESTAMP
        WHERE id = $3
      `, [teacherId, admin_id || null, existing.id]);
    } else {
      await db.run(`
        INSERT INTO department_observer_leaders (department_id, teacher_id, status, selected_by)
        VALUES ($1, $2, 'active', $3)
      `, [deptId, teacherId, admin_id || null]);
    }

    invalidateCache(`dept_obs_settings_${deptId}`);
    await logObserverAction(admin_id, admin_name || 'Admin', `Selected ${teacher.full_name} as Department Leader`, { teacher_id: teacherId, teacher_name: teacher.full_name }, deptId);

    res.json({ message: `Successfully assigned ${teacher.full_name} as Department Leader (Standby / Control Person).`, leader_name: teacher.full_name });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 8.4 POST Manual Leader Assignment to a specific class slot
router.post('/api/observer/leader/manual-assign', async (req, res) => {
  const { department_id, day, period, class_name, reason, admin_id, admin_name } = req.body;
  const deptId = department_id ? parseInt(department_id) : 1;
  const periodNum = parseInt(period);

  if (!day || !periodNum || !class_name) {
    return res.status(400).json({ error: 'Day, Period, and Class are required for manual assignment.' });
  }

  try {
    const leader = await getDepartmentObserverLeader(deptId);
    if (!leader) {
      return res.status(400).json({ error: 'No Department Leader has been selected for this department yet.' });
    }

    // Insert into observer_manual_assignments
    await db.run(`
      INSERT INTO observer_manual_assignments (department_id, day, period, class_name, teacher_id, is_leader, reason, assigned_by)
      VALUES ($1, $2, $3, $4, $5, true, $6, $7)
    `, [deptId, day.trim(), periodNum, class_name.trim(), leader.teacher_id, reason || 'Emergency observation replacement', admin_id || null]);

    await logObserverAction(admin_id, admin_name || 'Admin', `Manually Assigned Leader ${leader.teacher_name} to ${day} P${periodNum} ${class_name} (Reason: ${reason || 'N/A'})`, {
      leader_id: leader.teacher_id,
      day,
      period: periodNum,
      class_name,
      reason
    }, deptId);

    res.json({ message: `Successfully assigned Leader (${leader.teacher_name}) to ${day} Period ${periodNum} (${class_name}).` });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 8.5 CORE ALGORITHM: GENERATE OBSERVERS (FAIR + RANDOM ALLOCATION ENGINE)
router.post('/api/observer/generate', async (req, res) => {
  const { department_id, admin_id, admin_name } = req.body;
  const deptId = department_id ? parseInt(department_id) : 1;

  try {
    // 1. Check if Teacher Subject Selection is Locked/Finalized
    const selectionStatus = await getDepartmentSelectionStatus(deptId);
    if (!selectionStatus.isLocked) {
      return res.status(400).json({
        error: 'Teacher Subject Selection is not finalized yet. Please lock/finalize Teacher Subject Selection first before generating observers.',
        code: 'SELECTION_NOT_LOCKED'
      });
    }

    // 2. Parallel Data Gathering (100% Department-Isolated)
    const [
      settings,
      leader,
      assignedClasses,
      allTeachers,
      timetableSlots,
      teacherSelections,
      periodSettings,
      dept
    ] = await Promise.all([
      getDepartmentObserverSettings(deptId),
      getDepartmentObserverLeader(deptId),
      getDepartmentAssignedClasses(deptId),
      db.all(`SELECT id, full_name, username, phone FROM users WHERE role = 'teacher' AND department_id = $1 AND COALESCE(is_active, true) = true ORDER BY full_name ASC`, [deptId]),
      db.all(`SELECT * FROM teacher_selection_timetable WHERE department_id = $1 AND status = 'active' ORDER BY period ASC, class_name ASC`, [deptId]),
      db.all(`SELECT * FROM teacher_selections WHERE department_id = $1`, [deptId]),
      db.all(`SELECT day, period, is_enabled FROM teacher_selection_period_settings WHERE department_id = $1`, [deptId]),
      db.get(`SELECT name, code, active_days FROM departments WHERE id = $1`, [deptId])
    ]);

    if (!assignedClasses || assignedClasses.length === 0) {
      return res.status(400).json({ error: 'No classes assigned to this department. Please assign classes first.' });
    }

    if (!allTeachers || allTeachers.length === 0) {
      return res.status(400).json({ error: 'No active teachers found in this department.' });
    }

    if (!timetableSlots || timetableSlots.length === 0) {
      return res.status(400).json({ error: 'No published timetable entries found for this department.' });
    }

    const observersPerClass = settings ? (settings.observers_per_class || 2) : 2;
    const currentPeriodExclusion = settings ? (settings.current_period_exclusion !== false) : true;
    const nextPeriodExclusion = settings ? (settings.next_period_exclusion !== false) : true;
    const leaderRequired = settings ? (settings.leader_required !== false) : true;
    const leaderTeacherId = (leader && leaderRequired) ? leader.teacher_id : null;

    const assignedClassNames = new Set(assignedClasses.map(c => c.name.trim().toLowerCase()));
    const enabledPeriodsMap = new Map();
    (periodSettings || []).forEach(ps => {
      enabledPeriodsMap.set(`${ps.day}_${ps.period}`, ps.is_enabled !== false);
    });

    // Active operating days
    const activeDaysStr = (dept && dept.active_days) || 'Sunday,Monday,Tuesday,Wednesday,Thursday,Friday,Saturday';
    const activeDaysList = activeDaysStr.split(',').map(d => d.trim());

    // Map teacher selections by `day_period` -> Set of teacherIds teaching in that slot
    // Map `day_period_className` -> classTeacherId & subject
    const teachingSlotMap = new Map(); // key: `${day}_${period}` -> Set of teacher_ids
    const classTeachingMap = new Map(); // key: `${day}_${period}_${className.toLowerCase()}` -> selection object

    (teacherSelections || []).forEach(ts => {
      const slotKey = `${ts.day}_${ts.period}`;
      if (!teachingSlotMap.has(slotKey)) {
        teachingSlotMap.set(slotKey, new Set());
      }
      teachingSlotMap.get(slotKey).add(ts.teacher_id);

      const classKey = `${ts.day}_${ts.period}_${ts.class_name.trim().toLowerCase()}`;
      classTeachingMap.set(classKey, ts);
    });

    // Map timetable slots by `day_period` -> array of timetable entries for assigned classes
    const periodTimetableMap = new Map();
    timetableSlots.forEach(slot => {
      if (assignedClassNames.has(slot.class_name.trim().toLowerCase())) {
        const slotKey = `${slot.day}_${slot.period}`;
        if (!periodTimetableMap.has(slotKey)) {
          periodTimetableMap.set(slotKey, []);
        }
        periodTimetableMap.get(slotKey).push(slot);
      }
    });

    // Dynamic Fair Observer Duty Tracking Map
    const observerDutyCounts = new Map();
    allTeachers.forEach(t => observerDutyCounts.set(t.id, 0));

    const generatedAllocations = [];
    const validationErrors = [];
    const warnings = [];
    let totalClassesCount = 0;
    let requiredObserversCount = 0;
    let assignedObserversCount = 0;

    // Fisher-Yates shuffle with fair randomization
    function shuffleArray(arr) {
      const a = [...arr];
      for (let i = a.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [a[i], a[j]] = [a[j], a[i]];
      }
      return a;
    }

    // Process Day by Day and Period by Period (1 to 9)
    for (const day of activeDaysList) {
      for (let p = 1; p <= 9; p++) {
        const slotKey = `${day}_${p}`;
        const isPeriodEnabled = enabledPeriodsMap.has(slotKey) ? enabledPeriodsMap.get(slotKey) : true;
        if (!isPeriodEnabled) continue;

        const slotsInPeriod = periodTimetableMap.get(slotKey) || [];
        if (slotsInPeriod.length === 0) continue;

        const classCountInPeriod = slotsInPeriod.length;
        const requiredInPeriod = classCountInPeriod * observersPerClass;

        totalClassesCount += classCountInPeriod;
        requiredObserversCount += requiredInPeriod;

        // Current period teaching teachers (Rule 1)
        const currentTeachingTeachers = currentPeriodExclusion ? (teachingSlotMap.get(slotKey) || new Set()) : new Set();

        // Next period teaching teachers (Rule 2)
        const nextSlotKey = `${day}_${p + 1}`;
        const nextTeachingTeachers = nextPeriodExclusion ? (teachingSlotMap.get(nextSlotKey) || new Set()) : new Set();

        // Already assigned as observer in current period (Rule 4: max 1 observer duty per period)
        const assignedInCurrentPeriod = new Set();

        // Track per-class allocations in this period
        for (const slot of slotsInPeriod) {
          const className = slot.class_name.trim();
          const classKey = `${day}_${p}_${className.toLowerCase()}`;
          const classSelection = classTeachingMap.get(classKey);
          const classTeacherId = classSelection ? classSelection.teacher_id : null;
          const subjectName = classSelection ? classSelection.subject : slot.subject;

          const assignedObserversForThisClass = [];

          for (let slotNum = 1; slotNum <= observersPerClass; slotNum++) {
            // Find all eligible teachers for this slot
            const eligibleCandidates = [];

            for (const teacher of allTeachers) {
              const tId = teacher.id;

              // Rule 7: Active check
              if (teacher.is_active === false) continue;

              // Rule 5: Department Leader excluded
              if (leaderTeacherId && tId === leaderTeacherId) continue;

              // Rule 1: Current Period teaching clash
              if (currentTeachingTeachers.has(tId)) continue;

              // Rule 2: Next Period teaching clash
              if (nextTeachingTeachers.has(tId)) continue;

              // Rule 3: Class Teacher of this class cannot observe
              if (classTeacherId && tId === classTeacherId) continue;

              // Rule 4: Already assigned as observer in this same period
              if (assignedInCurrentPeriod.has(tId)) continue;

              eligibleCandidates.push({
                ...teacher,
                current_duty_count: observerDutyCounts.get(tId) || 0
              });
            }

            if (eligibleCandidates.length === 0) {
              // Insufficient observer handling
              const conflictMsg = `Insufficient observers for ${day} Period ${p} (${className} - Slot ${slotNum}). All available teachers are excluded by rules.`;
              validationErrors.push({
                day,
                period: p,
                class_name: className,
                slot_number: slotNum,
                required: requiredInPeriod,
                available: assignedInCurrentPeriod.size + assignedObserversForThisClass.length,
                missing: requiredInPeriod - (assignedInCurrentPeriod.size + assignedObserversForThisClass.length),
                message: conflictMsg,
                reasons: {
                  total_teachers: allTeachers.length,
                  teaching_current: currentTeachingTeachers.size,
                  teaching_next: nextTeachingTeachers.size,
                  is_leader: leaderTeacherId ? 1 : 0,
                  already_assigned_this_period: assignedInCurrentPeriod.size
                }
              });
              break;
            }

            // FAIR ALLOCATION: Sort by current_duty_count ascending, then randomly pick from lowest bucket
            eligibleCandidates.sort((a, b) => a.current_duty_count - b.current_duty_count);
            const minDutyCount = eligibleCandidates[0].current_duty_count;
            const lowestBucket = eligibleCandidates.filter(c => c.current_duty_count <= minDutyCount + 1);

            // Random selection from lowest bucket
            const shuffled = shuffleArray(lowestBucket);
            const chosenTeacher = shuffled[0];

            // Mark duty
            assignedInCurrentPeriod.add(chosenTeacher.id);
            assignedObserversForThisClass.push(chosenTeacher);
            observerDutyCounts.set(chosenTeacher.id, (observerDutyCounts.get(chosenTeacher.id) || 0) + 1);
            assignedObserversCount++;

            generatedAllocations.push({
              department_id: deptId,
              day,
              period: p,
              time_slot: slot.time_slot || STANDARD_PERIOD_TIMES[p]?.label || `P${p}`,
              timetable_id: slot.id,
              class_name: className,
              subject: subjectName,
              class_teacher_id: classTeacherId,
              class_teacher_name: classSelection ? (allTeachers.find(t => t.id === classTeacherId)?.full_name || 'Assigned Teacher') : 'Unassigned',
              observer_teacher_id: chosenTeacher.id,
              observer_teacher_name: chosenTeacher.full_name,
              observer_slot_number: slotNum,
              allocation_type: 'auto',
              status: 'draft'
            });
          }
        }
      }
    }

    // Check duty distribution balance warning
    const dutyValues = Array.from(observerDutyCounts.values());
    const maxDuties = Math.max(...dutyValues, 0);
    const minDuties = Math.min(...dutyValues, 0);
    const dutySpread = maxDuties - minDuties;
    if (dutySpread > 4) {
      warnings.push(`Duty spread is ${dutySpread} (Max: ${maxDuties}, Min: ${minDuties}). Consider adding more teachers to balance duty loads.`);
    }

    // Determine generation version and persist atomically inside transaction
    const lastGen = await db.get(`SELECT COALESCE(MAX(generation_version), 0) as max_v FROM observer_generation WHERE department_id = $1`, [deptId]);
    const nextVersion = (lastGen ? lastGen.max_v : 0) + 1;

    await db.transaction(async (tx) => {
      // Delete old draft allocations for this department
      await tx.query(`DELETE FROM observer_duty_allocations WHERE department_id = $1 AND status = 'draft'`, [deptId]);

      // Batch insert new draft allocations in safe 200-row chunks
      const chunkSize = 200;
      for (let i = 0; i < generatedAllocations.length; i += chunkSize) {
        const chunk = generatedAllocations.slice(i, i + chunkSize);
        const valueSets = [];
        const queryParams = [];
        let paramIndex = 1;

        chunk.forEach(alloc => {
          valueSets.push(`($${paramIndex++}, $${paramIndex++}, $${paramIndex++}, $${paramIndex++}, $${paramIndex++}, $${paramIndex++}, $${paramIndex++}, $${paramIndex++}, $${paramIndex++}, $${paramIndex++}, 'draft', $${paramIndex++})`);
          queryParams.push(
            deptId, alloc.day, alloc.period, alloc.timetable_id, alloc.class_name, alloc.subject,
            alloc.class_teacher_id, alloc.observer_teacher_id, alloc.observer_slot_number, alloc.allocation_type, nextVersion
          );
        });

        await tx.query(`
          INSERT INTO observer_duty_allocations (department_id, day, period, timetable_id, class_name, subject, class_teacher_id, observer_teacher_id, observer_slot_number, allocation_type, status, generation_version)
          VALUES ${valueSets.join(', ')}
        `, queryParams);
      }

      // Record generation metadata
      await tx.run(`
        INSERT INTO observer_generation (department_id, generation_version, status, total_classes, required_observers, assigned_observers, generated_by)
        VALUES ($1, $2, 'draft', $3, $4, $5, $6)
      `, [deptId, nextVersion, totalClassesCount, requiredObserversCount, assignedObserversCount, admin_id || null]);
    });

    invalidateCache(`dept_obs_`);
    await logObserverAction(admin_id, admin_name || 'Admin', `Generated Observer Schedule Draft (v${nextVersion}, ${assignedObserversCount}/${requiredObserversCount} observers assigned)`, {
      version: nextVersion,
      total_classes: totalClassesCount,
      required: requiredObserversCount,
      assigned: assignedObserversCount,
      conflicts_count: validationErrors.length
    }, deptId);

    res.json({
      success: validationErrors.length === 0,
      generation_version: nextVersion,
      status: 'draft',
      total_classes: totalClassesCount,
      required_observers: requiredObserversCount,
      assigned_observers: assignedObserversCount,
      unassigned_observers: Math.max(0, requiredObserversCount - assignedObserversCount),
      conflicts: validationErrors,
      warnings,
      validation_checklist: {
        no_current_period_teaching: true,
        no_next_period_teaching: true,
        no_duplicate_in_period: true,
        leader_excluded: leaderTeacherId ? true : false,
        department_isolated: true,
        observers_per_class_valid: validationErrors.length === 0,
        duty_balanced: dutySpread <= 4
      },
      allocations: generatedAllocations
    });
  } catch (err) {
    console.error('Observer Generation Error:', err);
    res.status(500).json({ error: err.message });
  }
});

// 8.6 LOCK OBSERVER SCHEDULE
router.post('/api/observer/lock', async (req, res) => {
  const { department_id, admin_id, admin_name, admin_role, force_lock } = req.body;
  const deptId = department_id ? parseInt(department_id) : 1;

  try {
    const latestGen = await db.get(`SELECT * FROM observer_generation WHERE department_id = $1 ORDER BY generation_version DESC, id DESC LIMIT 1`, [deptId]);
    if (!latestGen) {
      return res.status(400).json({ error: 'No generated observer schedule found to lock. Please generate observers first.' });
    }

    const version = latestGen.generation_version;

    // VALIDATE ALL RULES BEFORE LOCKING (Zero Conflict Guarantee)
    const [allocations, teacherSelections, leader, settings] = await Promise.all([
      db.all(`
        SELECT a.*, u.full_name as observer_name, u.is_active, u.department_id as obs_dept_id
        FROM observer_duty_allocations a
        JOIN users u ON a.observer_teacher_id = u.id
        WHERE a.department_id = $1 AND a.generation_version = $2
      `, [deptId, version]),
      db.all(`SELECT * FROM teacher_selections WHERE department_id = $1`, [deptId]),
      getDepartmentObserverLeader(deptId),
      getDepartmentObserverSettings(deptId)
    ]);

    if (!allocations || allocations.length === 0) {
      return res.status(400).json({ error: 'No observer allocations exist in this generation version.' });
    }

    const currentPeriodExclusion = settings ? (settings.current_period_exclusion !== false) : true;
    const nextPeriodExclusion = settings ? (settings.next_period_exclusion !== false) : true;
    const leaderRequired = settings ? (settings.leader_required !== false) : true;
    const leaderTeacherId = leader ? leader.teacher_id : null;

    const currentTeachingMap = new Map();
    teacherSelections.forEach(ts => {
      const k = `${ts.day}_${ts.period}_${ts.teacher_id}`;
      currentTeachingMap.set(k, ts);
    });

    const nextTeachingMap = new Map();
    teacherSelections.forEach(ts => {
      const k = `${ts.day}_${ts.period - 1}_${ts.teacher_id}`; // if teaching in period P, conflict for P-1 observer
      nextTeachingMap.set(k, ts);
    });

    const conflicts = [];
    const periodTeacherDutyMap = new Map();

    for (const a of allocations) {
      // 1. Inactive teacher check
      if (a.is_active === false) {
        conflicts.push(`Teacher ${a.observer_name} is inactive.`);
      }

      // 2. Department mismatch check
      if (a.obs_dept_id !== deptId) {
        conflicts.push(`Teacher ${a.observer_name} does not belong to this department.`);
      }

      // 3. Current period teaching conflict (Rule 1) - only if rule is enabled
      if (currentPeriodExclusion && currentTeachingMap.has(`${a.day}_${a.period}_${a.observer_teacher_id}`)) {
        conflicts.push(`Teacher ${a.observer_name} is teaching ${a.day} Period ${a.period} (Current period clash).`);
      }

      // 4. Next period teaching conflict (Rule 2) - only if rule is enabled
      if (nextPeriodExclusion && nextTeachingMap.has(`${a.day}_${a.period}_${a.observer_teacher_id}`)) {
        conflicts.push(`Teacher ${a.observer_name} is teaching in the next period ${a.day} Period ${a.period + 1}.`);
      }

      // 5. Class teacher clash (Rule 3)
      if (a.class_teacher_id && a.observer_teacher_id === a.class_teacher_id) {
        conflicts.push(`Teacher ${a.observer_name} is the class teacher of ${a.class_name} during ${a.day} Period ${a.period}.`);
      }

      // 6. Leader clash (Rule 5) - only if leader standby rule is active and allocation is automatic
      if (leaderRequired && leaderTeacherId && a.observer_teacher_id === leaderTeacherId && a.allocation_type !== 'manual') {
        conflicts.push(`Department Leader ${a.observer_name} is assigned as an automatic observer.`);
      }

      // 7. Duplicate observer duty in same period (Rule 4)
      const slotKey = `${a.day}_${a.period}_${a.observer_teacher_id}`;
      if (periodTeacherDutyMap.has(slotKey)) {
        conflicts.push(`Teacher ${a.observer_name} is assigned to multiple observer duties in ${a.day} Period ${a.period}.`);
      }
      periodTeacherDutyMap.set(slotKey, true);
    }

    if (conflicts.length > 0 && !force_lock) {
      return res.status(400).json({
        error: 'Cannot lock schedule: Critical conflicts detected.',
        conflicts,
        can_force_lock: true
      });
    }

    // Freeze Allocations
    await db.query(`UPDATE observer_duty_allocations SET status = 'locked' WHERE department_id = $1 AND generation_version = $2`, [deptId, version]);
    await db.query(`UPDATE observer_generation SET status = 'locked', locked_by = $1, locked_at = CURRENT_TIMESTAMP WHERE id = $2`, [admin_id || null, latestGen.id]);

    invalidateCache(`dept_obs_`);
    const actionLabel = force_lock && conflicts.length > 0
      ? `Force Locked Observer Schedule (v${version}) with ${conflicts.length} overridden conflict(s)`
      : `Locked Observer Schedule (v${version})`;
    await logObserverAction(admin_id, admin_name || 'Admin', actionLabel, { version, force_lock: Boolean(force_lock), conflicts }, deptId);

    res.json({
      success: true,
      message: `Observer Schedule (v${version}) is now LOCKED and official.` + (force_lock && conflicts.length > 0 ? ' (Force Locked by Admin)' : ''),
      status: 'locked',
      locked_at: new Date()
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 8.7 UNLOCK OBSERVER SCHEDULE
router.post('/api/observer/unlock', async (req, res) => {
  const { department_id, admin_id, admin_name } = req.body;
  const deptId = department_id ? parseInt(department_id) : 1;

  try {
    const latestGen = await db.get(`SELECT * FROM observer_generation WHERE department_id = $1 ORDER BY generation_version DESC, id DESC LIMIT 1`, [deptId]);
    if (!latestGen) {
      return res.status(400).json({ error: 'No observer schedule found.' });
    }

    const version = latestGen.generation_version;
    await db.query(`UPDATE observer_duty_allocations SET status = 'draft' WHERE department_id = $1 AND generation_version = $2`, [deptId, version]);
    await db.query(`UPDATE observer_generation SET status = 'draft', locked_by = NULL, locked_at = NULL WHERE id = $1`, [latestGen.id]);

    invalidateCache(`dept_obs_`);
    await logObserverAction(admin_id, admin_name || 'Admin', `Unlocked Observer Schedule (v${version})`, { version }, deptId);

    res.json({
      success: true,
      message: `Observer Schedule (v${version}) has been UNLOCKED. Changes and regenerations are now permitted.`,
      status: 'draft'
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 8.8 OBSERVER DUTY OVERVIEW (PERIOD-WISE FULL MATRIX)
router.get('/api/observer/overview', async (req, res) => {
  try {
    const deptId = req.query.department_id ? parseInt(req.query.department_id) : 1;
    const dayFilter = req.query.day;

    const [latestGen, leader, dept, assignedClasses] = await Promise.all([
      db.get(`SELECT * FROM observer_generation WHERE department_id = $1 ORDER BY generation_version DESC, id DESC LIMIT 1`, [deptId]),
      getDepartmentObserverLeader(deptId),
      db.get(`SELECT name, code, active_days FROM departments WHERE id = $1`, [deptId]),
      getDepartmentAssignedClasses(deptId)
    ]);

    if (!latestGen) {
      return res.json({
        department_id: deptId,
        department_name: dept ? dept.name : 'MEDIA',
        is_locked: false,
        status: 'EMPTY',
        leader: leader || null,
        schedule: []
      });
    }

    const version = latestGen.generation_version;
    let whereDay = '';
    const params = [deptId, version];
    if (dayFilter && dayFilter !== 'all') {
      params.push(dayFilter);
      whereDay = ` AND a.day = $3`;
    }

    const allocations = await db.all(`
      SELECT 
        a.*,
        u_obs.full_name as observer_name,
        u_obs.phone as observer_phone,
        COALESCE(u_teacher.full_name, u_sel_teacher.full_name, 'Unassigned') as class_teacher_name,
        COALESCE(a.subject, ts.subject, t.subject, 'General') as resolved_subject,
        t.time_slot
      FROM observer_duty_allocations a
      JOIN users u_obs ON a.observer_teacher_id = u_obs.id
      LEFT JOIN users u_teacher ON a.class_teacher_id = u_teacher.id
      LEFT JOIN teacher_selection_timetable t ON a.timetable_id = t.id
      LEFT JOIN teacher_selections ts ON (ts.department_id = a.department_id AND ts.day = a.day AND ts.period = a.period AND LOWER(TRIM(ts.class_name)) = LOWER(TRIM(a.class_name)))
      LEFT JOIN users u_sel_teacher ON ts.teacher_id = u_sel_teacher.id
      WHERE a.department_id = $1 AND a.generation_version = $2 ${whereDay}
      ORDER BY 
        CASE a.day 
          WHEN 'Sunday' THEN 1 
          WHEN 'Monday' THEN 2 
          WHEN 'Tuesday' THEN 3 
          WHEN 'Wednesday' THEN 4 
          WHEN 'Thursday' THEN 5 
          WHEN 'Friday' THEN 6 
          WHEN 'Saturday' THEN 7 
          ELSE 8 
        END, a.period ASC, a.class_name ASC, a.observer_slot_number ASC
    `, params);

    // Group into structured Matrix: Day -> Period -> Class -> { class_teacher, observer_1, observer_2 }
    const matrix = [];
    const groupedMap = new Map();

    allocations.forEach(a => {
      const key = `${a.day}_${a.period}_${a.class_name}`;
      if (!groupedMap.has(key)) {
        groupedMap.set(key, {
          day: a.day,
          period: a.period,
          time_slot: a.time_slot || STANDARD_PERIOD_TIMES[a.period]?.label || `P${a.period}`,
          class_name: a.class_name,
          subject: a.resolved_subject || a.subject || 'General',
          subject_code: a.resolved_subject || a.subject || 'General',
          subject_name: a.resolved_subject || a.subject || 'General',
          class_teacher_id: a.class_teacher_id,
          class_teacher_name: a.class_teacher_name || 'Unassigned',
          teaching_teacher_name: a.class_teacher_name || 'Unassigned',
          observer_1_id: null,
          observer_1_name: null,
          observer_2_id: null,
          observer_2_name: null,
          leader_name: leader ? leader.teacher_name : null,
          status: a.status
        });
      }

      const item = groupedMap.get(key);
      if (a.observer_slot_number === 1) {
        item.observer_1_id = a.observer_teacher_id;
        item.observer_1_name = a.observer_name;
      } else if (a.observer_slot_number === 2) {
        item.observer_2_id = a.observer_teacher_id;
        item.observer_2_name = a.observer_name;
      }
    });

    res.json({
      department_id: deptId,
      department_name: dept ? dept.name : 'MEDIA',
      generation_version: version,
      status: latestGen.status,
      is_locked: latestGen.status === 'locked',
      leader: leader || null,
      active_days: (dept && dept.active_days) || 'Sunday,Monday,Tuesday,Wednesday,Thursday,Friday,Saturday',
      total_classes: latestGen.total_classes,
      required_observers: latestGen.required_observers,
      assigned_observers: latestGen.assigned_observers,
      schedule: Array.from(groupedMap.values())
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 8.9 TEACHER-WISE DUTY BALANCE TABLE
router.get('/api/observer/teacher-balance', async (req, res) => {
  try {
    const deptId = req.query.department_id ? parseInt(req.query.department_id) : 1;

    const [latestGen, teachers, leader, dept] = await Promise.all([
      db.get(`SELECT * FROM observer_generation WHERE department_id = $1 ORDER BY generation_version DESC, id DESC LIMIT 1`, [deptId]),
      db.all(`
        SELECT u.id, u.full_name, u.username, u.email, u.phone
        FROM users u
        WHERE u.role = 'teacher' AND u.department_id = $1 AND COALESCE(u.is_active, true) = true
        ORDER BY u.full_name ASC
      `, [deptId]),
      getDepartmentObserverLeader(deptId),
      db.get(`SELECT name FROM departments WHERE id = $1`, [deptId])
    ]);

    const version = latestGen ? latestGen.generation_version : null;

    // Fetch Teaching Duties per teacher
    const teachingCounts = await db.all(`
      SELECT teacher_id, count(*)::int as teaching_count
      FROM teacher_selections
      WHERE department_id = $1
      GROUP BY teacher_id
    `, [deptId]);

    const teachingMap = new Map();
    teachingCounts.forEach(tc => teachingMap.set(tc.teacher_id, tc.teaching_count));

    // Fetch Observer Duties per teacher (for current generation version)
    const observerDuties = version ? await db.all(`
      SELECT 
        a.observer_teacher_id as teacher_id, 
        a.day, 
        a.period, 
        a.class_name, 
        a.subject,
        t.time_slot
      FROM observer_duty_allocations a
      LEFT JOIN teacher_selection_timetable t ON a.timetable_id = t.id
      WHERE a.department_id = $1 AND a.generation_version = $2
      ORDER BY 
        CASE a.day 
          WHEN 'Sunday' THEN 1 
          WHEN 'Monday' THEN 2 
          WHEN 'Tuesday' THEN 3 
          WHEN 'Wednesday' THEN 4 
          WHEN 'Thursday' THEN 5 
          WHEN 'Friday' THEN 6 
          WHEN 'Saturday' THEN 7 
          ELSE 8 
        END, a.period ASC
    `, [deptId, version]) : [];

    const observerMap = new Map();
    observerDuties.forEach(od => {
      if (!observerMap.has(od.teacher_id)) {
        observerMap.set(od.teacher_id, []);
      }
      observerMap.get(od.teacher_id).push(od);
    });

    const leaderId = leader ? leader.teacher_id : null;

    const balanceTable = teachers.map(t => {
      const teachingCount = teachingMap.get(t.id) || 0;
      const obsList = observerMap.get(t.id) || [];
      const observerCount = obsList.length;
      const totalDuties = teachingCount + observerCount;
      const isLeader = Boolean(leaderId && t.id === leaderId);

      return {
        teacher_id: t.id,
        teacher_name: t.full_name,
        username: t.username,
        phone: t.phone,
        is_leader: isLeader,
        role_label: isLeader ? 'Department Leader (Standby)' : 'Teacher / Observer',
        teaching_duties: teachingCount,
        observer_duties: observerCount,
        total_duties: totalDuties,
        observer_slots: obsList
      };
    });

    // Calculate averages and deviation
    const nonLeaderRows = balanceTable.filter(r => !r.is_leader);
    const avgObserver = nonLeaderRows.length > 0 ? (nonLeaderRows.reduce((sum, r) => sum + r.observer_duties, 0) / nonLeaderRows.length) : 0;

    const finalBalance = balanceTable.map(r => {
      let balanceStatus = 'BALANCED';
      if (r.is_leader) {
        balanceStatus = 'LEADER_STANDBY';
      } else if (r.observer_duties > avgObserver + 2) {
        balanceStatus = 'HEAVY';
      } else if (r.observer_duties < avgObserver - 2 && r.observer_duties > 0) {
        balanceStatus = 'LIGHT';
      }
      return {
        ...r,
        balance_status: balanceStatus
      };
    });

    res.json({
      department_id: deptId,
      department_name: dept ? dept.name : 'MEDIA',
      generation_version: version,
      is_locked: Boolean(latestGen && latestGen.status === 'locked'),
      average_observer_duty: Math.round(avgObserver * 10) / 10,
      leader: leader || null,
      balance: finalBalance
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 8.10 LIVE / CURRENT PERIOD OBSERVER MOVEMENT VIEW
router.get('/api/observer/live-movement', async (req, res) => {
  try {
    const deptId = req.query.department_id ? parseInt(req.query.department_id) : 1;
    const overrideDay = req.query.day;
    const overridePeriod = req.query.period ? parseInt(req.query.period) : null;

    // Detect server/local time in IST (+05:30)
    const now = new Date();
    const utcTime = now.getTime() + (now.getTimezoneOffset() * 60000);
    const istDate = new Date(utcTime + (3600000 * 5.5)); // IST timezone

    const dayNames = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
    const detectedDay = dayNames[istDate.getDay()];
    const currentHour = istDate.getHours();
    const currentMin = istDate.getMinutes();
    const currentTimeStr = `${String(currentHour).padStart(2, '0')}:${String(currentMin).padStart(2, '0')}`;

    // Map time to period (7:30 to 16:10 standard time table slots)
    let detectedPeriod = 1;
    if (currentTimeStr < '08:15') detectedPeriod = 1;
    else if (currentTimeStr < '09:00') detectedPeriod = 2;
    else if (currentTimeStr < '09:45') detectedPeriod = 3;
    else if (currentTimeStr < '11:15') detectedPeriod = 4;
    else if (currentTimeStr < '12:10') detectedPeriod = 5;
    else if (currentTimeStr < '12:55') detectedPeriod = 6;
    else if (currentTimeStr < '14:40') detectedPeriod = 7;
    else if (currentTimeStr < '15:20') detectedPeriod = 8;
    else detectedPeriod = 9;

    const activeDay = overrideDay || detectedDay;
    const activePeriod = overridePeriod || detectedPeriod;

    const [latestGen, teachers, leader, dept, assignedClasses] = await Promise.all([
      db.get(`SELECT * FROM observer_generation WHERE department_id = $1 ORDER BY generation_version DESC, id DESC LIMIT 1`, [deptId]),
      db.all(`SELECT id, full_name, username, phone FROM users WHERE role = 'teacher' AND department_id = $1 AND COALESCE(is_active, true) = true ORDER BY full_name ASC`, [deptId]),
      getDepartmentObserverLeader(deptId),
      db.get(`SELECT name, code FROM departments WHERE id = $1`, [deptId]),
      getDepartmentAssignedClasses(deptId)
    ]);

    const version = latestGen ? latestGen.generation_version : null;
    const leaderId = leader ? leader.teacher_id : null;

    // Fetch teaching teachers in current period
    const teachingSelections = await db.all(`
      SELECT ts.*, u.full_name as teacher_name
      FROM teacher_selections ts
      JOIN users u ON ts.teacher_id = u.id
      WHERE ts.department_id = $1 AND ts.day = $2 AND ts.period = $3
    `, [deptId, activeDay, activePeriod]);

    // Fetch observer allocations in current period
    const observerAllocations = version ? await db.all(`
      SELECT 
        a.*, 
        u_obs.full_name as observer_name,
        u_obs.phone as observer_phone,
        u_teacher.full_name as class_teacher_name
      FROM observer_duty_allocations a
      JOIN users u_obs ON a.observer_teacher_id = u_obs.id
      LEFT JOIN users u_teacher ON a.class_teacher_id = u_teacher.id
      WHERE a.department_id = $1 AND a.generation_version = $2 AND a.day = $3 AND a.period = $4
      ORDER BY a.class_name ASC, a.observer_slot_number ASC
    `, [deptId, version, activeDay, activePeriod]) : [];

    // Group into 4 categories:
    // 1. Teaching
    const teachingList = teachingSelections.map(ts => ({
      teacher_id: ts.teacher_id,
      teacher_name: ts.teacher_name,
      role: 'TEACHING',
      location: ts.class_name,
      subject: ts.subject,
      badge_class: 'badge-success'
    }));

    // 2. Observer
    const observerList = observerAllocations.map(oa => ({
      teacher_id: oa.observer_teacher_id,
      teacher_name: oa.observer_name,
      role: 'OBSERVER',
      slot_number: oa.observer_slot_number,
      location: oa.class_name,
      subject: oa.subject,
      class_teacher_name: oa.class_teacher_name || 'Class Teacher',
      badge_class: 'badge-primary'
    }));

    const busyTeacherIds = new Set();
    teachingList.forEach(t => busyTeacherIds.add(t.teacher_id));
    observerList.forEach(o => busyTeacherIds.add(o.teacher_id));

    // 3. Leader / Standby
    let leaderInfo = null;
    if (leader) {
      busyTeacherIds.add(leader.teacher_id);
      leaderInfo = {
        teacher_id: leader.teacher_id,
        teacher_name: leader.teacher_name,
        role: 'LEADER_STANDBY',
        status_label: 'Standby / Control Person',
        phone: leader.phone,
        badge_class: 'badge-warning'
      };
    }

    // 4. Free Teachers
    const freeList = teachers
      .filter(t => !busyTeacherIds.has(t.id))
      .map(t => ({
        teacher_id: t.id,
        teacher_name: t.full_name,
        role: 'FREE',
        status_label: 'Free / Available for Emergency',
        phone: t.phone,
        badge_class: 'badge-secondary'
      }));

    // Class-wise snapshot for this period
    const classSnapshotMap = new Map();
    assignedClasses.forEach(c => {
      classSnapshotMap.set(c.name, {
        class_name: c.name,
        subject: '—',
        class_teacher_name: 'Unassigned',
        observer_1_name: 'Unassigned',
        observer_2_name: 'Unassigned'
      });
    });

    teachingSelections.forEach(ts => {
      if (classSnapshotMap.has(ts.class_name)) {
        const item = classSnapshotMap.get(ts.class_name);
        item.class_teacher_name = ts.teacher_name;
        item.subject = ts.subject;
      }
    });

    observerAllocations.forEach(oa => {
      if (classSnapshotMap.has(oa.class_name)) {
        const item = classSnapshotMap.get(oa.class_name);
        if (oa.observer_slot_number === 1) item.observer_1_name = oa.observer_name;
        else if (oa.observer_slot_number === 2) item.observer_2_name = oa.observer_name;
      }
    });

    res.json({
      department_id: deptId,
      department_name: dept ? dept.name : 'MEDIA',
      current_day: activeDay,
      current_period: activePeriod,
      detected_day: detectedDay,
      detected_period: detectedPeriod,
      time_slot: STANDARD_PERIOD_TIMES[activePeriod]?.label || `P${activePeriod}`,
      server_time: istDate,
      is_locked: Boolean(latestGen && latestGen.status === 'locked'),
      summary: {
        total_teachers: teachers.length,
        teaching_count: teachingList.length,
        observer_count: observerList.length,
        leader_count: leaderInfo ? 1 : 0,
        free_count: freeList.length
      },
      teaching: teachingList,
      observers: observerList,
      leader: leaderInfo,
      free: freeList,
      class_snapshot: Array.from(classSnapshotMap.values())
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 8.11 TEACHER MOVEMENT TRACKER (SEARCH SINGLE TEACHER)
router.get('/api/observer/teacher-movement', async (req, res) => {
  try {
    const teacherId = parseInt(req.query.teacher_id);
    const deptId = req.query.department_id ? parseInt(req.query.department_id) : 1;

    if (!teacherId) {
      return res.status(400).json({ error: 'Teacher ID is required.' });
    }

    const [teacher, leader, latestGen, teachingSlots, observerSlots] = await Promise.all([
      db.get(`SELECT id, full_name, username, phone, department_id FROM users WHERE id = $1`, [teacherId]),
      getDepartmentObserverLeader(deptId),
      db.get(`SELECT * FROM observer_generation WHERE department_id = $1 ORDER BY generation_version DESC, id DESC LIMIT 1`, [deptId]),
      db.all(`SELECT * FROM teacher_selections WHERE teacher_id = $1 ORDER BY period ASC`, [teacherId]),
      db.all(`
        SELECT a.*, u_teacher.full_name as class_teacher_name, t.time_slot
        FROM observer_duty_allocations a
        LEFT JOIN users u_teacher ON a.class_teacher_id = u_teacher.id
        LEFT JOIN teacher_selection_timetable t ON a.timetable_id = t.id
        WHERE a.observer_teacher_id = $1
        ORDER BY a.period ASC
      `, [teacherId])
    ]);

    if (!teacher) {
      return res.status(404).json({ error: 'Teacher not found.' });
    }

    const isLeader = Boolean(leader && leader.teacher_id === teacherId);

    res.json({
      teacher_id: teacher.id,
      teacher_name: teacher.full_name,
      username: teacher.username,
      phone: teacher.phone,
      is_leader: isLeader,
      role: isLeader ? 'Department Leader (Standby)' : 'Teacher',
      teaching_schedule: teachingSlots,
      observer_schedule: observerSlots
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 8.12 CLASS MOVEMENT TRACKER (DAY-WISE MOVEMENT OF OBSERVERS FOR A CLASS)
router.get('/api/observer/class-movement', async (req, res) => {
  try {
    const deptId = req.query.department_id ? parseInt(req.query.department_id) : 1;
    const className = req.query.class_name;

    if (!className) {
      return res.status(400).json({ error: 'Class name is required.' });
    }

    const latestGen = await db.get(`SELECT * FROM observer_generation WHERE department_id = $1 ORDER BY generation_version DESC, id DESC LIMIT 1`, [deptId]);
    const version = latestGen ? latestGen.generation_version : null;

    if (!version) {
      return res.json({ class_name: className, movement: [] });
    }

    const rows = await db.all(`
      SELECT 
        a.day, 
        a.period, 
        a.class_name, 
        a.subject, 
        a.observer_slot_number,
        u_obs.full_name as observer_name,
        u_teacher.full_name as class_teacher_name,
        t.time_slot
      FROM observer_duty_allocations a
      JOIN users u_obs ON a.observer_teacher_id = u_obs.id
      LEFT JOIN users u_teacher ON a.class_teacher_id = u_teacher.id
      LEFT JOIN teacher_selection_timetable t ON a.timetable_id = t.id
      WHERE a.department_id = $1 AND a.generation_version = $2 AND LOWER(a.class_name) = LOWER($3)
      ORDER BY 
        CASE a.day 
          WHEN 'Sunday' THEN 1 
          WHEN 'Monday' THEN 2 
          WHEN 'Tuesday' THEN 3 
          WHEN 'Wednesday' THEN 4 
          WHEN 'Thursday' THEN 5 
          WHEN 'Friday' THEN 6 
          WHEN 'Saturday' THEN 7 
          ELSE 8 
        END, a.period ASC, a.observer_slot_number ASC
    `, [deptId, version, className.trim()]);

    const movementMap = new Map();
    rows.forEach(r => {
      const key = `${r.day}_${r.period}`;
      if (!movementMap.has(key)) {
        movementMap.set(key, {
          day: r.day,
          period: r.period,
          time_slot: r.time_slot || STANDARD_PERIOD_TIMES[r.period]?.label || `P${r.period}`,
          class_name: r.class_name,
          subject: r.subject,
          class_teacher_name: r.class_teacher_name || 'Unassigned',
          observer_1: null,
          observer_2: null
        });
      }
      const item = movementMap.get(key);
      if (r.observer_slot_number === 1) item.observer_1 = r.observer_name;
      else if (r.observer_slot_number === 2) item.observer_2 = r.observer_name;
    });

    res.json({
      department_id: deptId,
      class_name: className,
      movement: Array.from(movementMap.values())
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 8.13 OBSERVER MANUAL EDIT & SLOT ELIGIBILITY (POST-LOCK EDITING ENGINE)
// -------------------------------------------------------------------------

// Helper: Calculate Teacher Eligibility for a Specific Observer Slot
async function calculateSlotEligibility(deptId, day, period, className, slotNum, currentObs1Id, currentObs2Id) {
  const periodNum = parseInt(period);
  const slotNumber = parseInt(slotNum) || 1;

  const [latestGen, leader, allTeachers, currentTeaching, nextTeaching, currentPeriodObservers, dutyCounts] = await Promise.all([
    db.get(`SELECT * FROM observer_generation WHERE department_id = $1 ORDER BY generation_version DESC, id DESC LIMIT 1`, [deptId]),
    getDepartmentObserverLeader(deptId),
    db.all(`SELECT id, full_name, username, phone, is_active, department_id FROM users WHERE role = 'teacher' AND department_id = $1 AND COALESCE(is_active, true) = true ORDER BY full_name ASC`, [deptId]),
    db.all(`SELECT * FROM teacher_selections WHERE department_id = $1 AND day = $2 AND period = $3`, [deptId, day, periodNum]),
    db.all(`SELECT * FROM teacher_selections WHERE department_id = $1 AND day = $2 AND period = $3`, [deptId, day, periodNum + 1]),
    db.all(`SELECT * FROM observer_duty_allocations WHERE department_id = $1 AND day = $2 AND period = $3`, [deptId, day, periodNum]),
    db.all(`SELECT observer_teacher_id, count(*)::int as count FROM observer_duty_allocations WHERE department_id = $1 GROUP BY observer_teacher_id`, [deptId])
  ]);

  const version = latestGen ? latestGen.generation_version : 1;
  const leaderTeacherId = leader ? leader.teacher_id : null;

  // Map duty counts
  const dutyMap = new Map();
  dutyCounts.forEach(d => dutyMap.set(d.observer_teacher_id, d.count));

  // Compute average duty
  const totalDuties = dutyCounts.reduce((sum, d) => sum + d.count, 0);
  const avgDuty = allTeachers.length > 0 ? (totalDuties / allTeachers.length) : 0;

  // Current period teaching map
  const currentTeachingMap = new Map(); // teacher_id -> selection
  let currentClassTeacherId = null;
  currentTeaching.forEach(ts => {
    currentTeachingMap.set(ts.teacher_id, ts);
    if (ts.class_name && ts.class_name.trim().toLowerCase() === className.trim().toLowerCase()) {
      currentClassTeacherId = ts.teacher_id;
    }
  });

  // Next period teaching map on SAME CLASS (Rule 2)
  const nextSameClassTeachingTeacherIds = new Set();
  nextTeaching.forEach(ts => {
    if (ts.class_name && ts.class_name.trim().toLowerCase() === className.trim().toLowerCase()) {
      nextSameClassTeachingTeacherIds.add(ts.teacher_id);
    }
  });

  // Observer assignments in this period (Rule 4: other class observer clash)
  const otherClassObserverTeacherIds = new Set();
  (currentPeriodObservers || []).forEach(oa => {
    if (oa.generation_version === version) {
      const isSameClassAndSlot = oa.class_name.trim().toLowerCase() === className.trim().toLowerCase() && oa.observer_slot_number === slotNumber;
      if (!isSameClassAndSlot) {
        // If it's a different class in the same period, they cannot observe both
        if (oa.class_name.trim().toLowerCase() !== className.trim().toLowerCase()) {
          otherClassObserverTeacherIds.add(oa.observer_teacher_id);
        }
      }
    }
  });

  const parsedObs1Id = currentObs1Id ? parseInt(currentObs1Id) : null;
  const parsedObs2Id = currentObs2Id ? parseInt(currentObs2Id) : null;

  return allTeachers.map(teacher => {
    const tId = teacher.id;
    const dutyCount = dutyMap.get(tId) || 0;
    const isLeader = Boolean(leaderTeacherId && tId === leaderTeacherId);

    let isEligible = true;
    let hardBlockReason = null;
    let hardBlockCode = null;
    const warnings = [];

    // HARD RESTRICTION 1: Inactive or Department Mismatch
    if (teacher.is_active === false) {
      isEligible = false;
      hardBlockReason = 'Teacher is inactive';
      hardBlockCode = 'INACTIVE';
    } else if (teacher.department_id !== deptId) {
      isEligible = false;
      hardBlockReason = 'Teacher belongs to another department';
      hardBlockCode = 'DEPT_MISMATCH';
    }

    // HARD RESTRICTION 2: Rule 1 — Current Period Teacher (Same Class or busy teaching)
    else if (currentTeachingMap.has(tId)) {
      const ts = currentTeachingMap.get(tId);
      isEligible = false;
      hardBlockCode = 'RULE_1_CURRENT_PERIOD';
      if (ts.class_name && ts.class_name.trim().toLowerCase() === className.trim().toLowerCase()) {
        hardBlockReason = `Teaching ${className} in current period (Rule 1)`;
      } else {
        hardBlockReason = `Teaching ${ts.class_name} in current period (Rule 1)`;
      }
    }

    // HARD RESTRICTION 3: Rule 2 — Next Period Teacher for SAME CLASS
    else if (nextSameClassTeachingTeacherIds.has(tId)) {
      isEligible = false;
      hardBlockCode = 'RULE_2_NEXT_PERIOD_SAME_CLASS';
      hardBlockReason = `Teaching ${className} in next period (Rule 2)`;
    }

    // HARD RESTRICTION 4: Duplicate Observer (Slot 1 == Slot 2)
    else if (slotNumber === 1 && parsedObs2Id && tId === parsedObs2Id) {
      isEligible = false;
      hardBlockCode = 'DUPLICATE_OBSERVER';
      hardBlockReason = 'Already assigned as Observer 2 for this class';
    } else if (slotNumber === 2 && parsedObs1Id && tId === parsedObs1Id) {
      isEligible = false;
      hardBlockCode = 'DUPLICATE_OBSERVER';
      hardBlockReason = 'Already assigned as Observer 1 for this class';
    }

    // HARD RESTRICTION 5: Rule 4 — Already Observer in another class for this same period
    else if (otherClassObserverTeacherIds.has(tId)) {
      isEligible = false;
      hardBlockCode = 'RULE_4_PERIOD_DUTY_CLASH';
      hardBlockReason = `Already assigned as observer for another class in this period`;
    }

    // SOFT WARNING 1: Rule 6 — Duty Balance Warning (Allow selection, show warning)
    if (dutyCount > avgDuty + 1 || dutyCount >= 5) {
      warnings.push({
        type: 'DUTY_BALANCE',
        title: 'Duty Balance Warning',
        duty_count: dutyCount,
        message: `${dutyCount} Observer Duties (Balance Warning)`
      });
    }

    // SOFT WARNING 2: Rule 5 — Department Leader (Standby leader, manual assignment allowed)
    if (isLeader) {
      warnings.push({
        type: 'LEADER_STANDBY',
        title: 'Department Leader',
        message: 'Department Leader — Manual Assignment Allowed'
      });
    }

    return {
      teacher_id: tId,
      teacher_name: teacher.full_name,
      username: teacher.username,
      phone: teacher.phone,
      is_eligible: isEligible,
      hard_block_code: hardBlockCode,
      hard_block_reason: hardBlockReason,
      is_leader: isLeader,
      duty_count: dutyCount,
      has_warnings: warnings.length > 0,
      warnings,
      badge_status: !isEligible ? 'BLOCKED' : (warnings.length > 0 ? (isLeader ? 'LEADER' : 'WARNING') : 'ELIGIBLE')
    };
  });
}

// 8.13 GET Observer Slot Teacher Eligibility List
router.get('/api/observer/slot-eligibility', async (req, res) => {
  try {
    const deptId = req.query.department_id ? parseInt(req.query.department_id) : 1;
    const { day, period, class_name, slot_number, current_obs1_id, current_obs2_id } = req.query;

    if (!day || !period || !class_name) {
      return res.status(400).json({ error: 'day, period, and class_name are required.' });
    }

    const eligibilityList = await calculateSlotEligibility(
      deptId,
      day.trim(),
      parseInt(period),
      class_name.trim(),
      parseInt(slot_number) || 1,
      current_obs1_id,
      current_obs2_id
    );

    res.json({
      department_id: deptId,
      day: day.trim(),
      period: parseInt(period),
      class_name: class_name.trim(),
      slot_number: parseInt(slot_number) || 1,
      teachers: eligibilityList
    });
  } catch (err) {
    console.error('Error fetching slot eligibility:', err);
    res.status(500).json({ error: err.message });
  }
});

// 8.14 POST Admin Manual Edit Observer Assignment (After Schedule Lock)
router.post('/api/observer/manual-edit', async (req, res) => {
  const {
    department_id,
    day,
    period,
    class_name,
    observer_slot_number,
    new_observer_id,
    observer_1_id,
    observer_2_id,
    reason,
    admin_id,
    admin_name
  } = req.body;

  const deptId = department_id ? parseInt(department_id) : 1;
  const periodNum = parseInt(period);
  const className = class_name ? class_name.trim() : null;

  if (!day || !periodNum || !className) {
    return res.status(400).json({ error: 'Department, Day, Period, and Class are required.' });
  }

  try {
    // 1. Department isolation verification
    const dept = await db.get(`SELECT id, name FROM departments WHERE id = $1`, [deptId]);
    if (!dept) {
      return res.status(400).json({ error: 'Department not found.' });
    }

    // 2. Fetch latest observer generation
    const latestGen = await db.get(`SELECT * FROM observer_generation WHERE department_id = $1 ORDER BY generation_version DESC, id DESC LIMIT 1`, [deptId]);
    if (!latestGen) {
      return res.status(400).json({ error: 'No observer schedule found for this department.' });
    }
    const version = latestGen.generation_version;

    // Fetch existing allocations for this specific class slot
    const existingAllocations = await db.all(`
      SELECT a.*, u.full_name as current_observer_name
      FROM observer_duty_allocations a
      JOIN users u ON a.observer_teacher_id = u.id
      WHERE a.department_id = $1 AND a.generation_version = $2 AND a.day = $3 AND a.period = $4 AND LOWER(a.class_name) = LOWER($5)
      ORDER BY a.observer_slot_number ASC
    `, [deptId, version, day.trim(), periodNum, className]);

    const existingSlot1 = existingAllocations.find(a => a.observer_slot_number === 1);
    const existingSlot2 = existingAllocations.find(a => a.observer_slot_number === 2);

    // Determine target updates: support both single slot update or dual slot update
    let targetObs1Id = observer_1_id !== undefined ? (observer_1_id ? parseInt(observer_1_id) : null) : (existingSlot1 ? existingSlot1.observer_teacher_id : null);
    let targetObs2Id = observer_2_id !== undefined ? (observer_2_id ? parseInt(observer_2_id) : null) : (existingSlot2 ? existingSlot2.observer_teacher_id : null);

    if (observer_slot_number && new_observer_id) {
      if (parseInt(observer_slot_number) === 1) {
        targetObs1Id = parseInt(new_observer_id);
      } else if (parseInt(observer_slot_number) === 2) {
        targetObs2Id = parseInt(new_observer_id);
      }
    }

    if (!targetObs1Id && !targetObs2Id) {
      return res.status(400).json({ error: 'At least one observer must be selected.' });
    }

    // HARD RESTRICTION: DUPLICATE OBSERVER (Rule 7)
    if (targetObs1Id && targetObs2Id && targetObs1Id === targetObs2Id) {
      const dupTeacher = await db.get(`SELECT full_name FROM users WHERE id = $1`, [targetObs1Id]);
      const tName = dupTeacher ? dupTeacher.full_name : 'This teacher';
      return res.status(400).json({
        error: `⚠️ Duplicate Observer: ${tName} cannot be assigned as both Observer 1 and Observer 2 for ${className} during ${day} Period ${periodNum}.`,
        code: 'DUPLICATE_OBSERVER'
      });
    }

    // Validate Observer 1 if provided/changed
    const updates = [];
    if (targetObs1Id) {
      const eligibility1 = await calculateSlotEligibility(deptId, day.trim(), periodNum, className, 1, targetObs1Id, targetObs2Id);
      const teacher1Eligibility = eligibility1.find(t => t.teacher_id === targetObs1Id);

      if (!teacher1Eligibility) {
        return res.status(400).json({ error: 'Selected Observer 1 teacher not found in this department.' });
      }

      if (!teacher1Eligibility.is_eligible) {
        return res.status(400).json({
          error: `⚠️ Observer Assignment Not Allowed\n\n${teacher1Eligibility.teacher_name} cannot be assigned as Observer 1:\n${teacher1Eligibility.hard_block_reason}.\n\nPlease select another eligible teacher.`,
          code: teacher1Eligibility.hard_block_code,
          reason: teacher1Eligibility.hard_block_reason
        });
      }

      updates.push({
        slot_number: 1,
        new_teacher_id: targetObs1Id,
        new_teacher_name: teacher1Eligibility.teacher_name,
        prev_teacher_id: existingSlot1 ? existingSlot1.observer_teacher_id : null,
        prev_teacher_name: existingSlot1 ? existingSlot1.current_observer_name : 'Unassigned',
        is_changed: !existingSlot1 || existingSlot1.observer_teacher_id !== targetObs1Id
      });
    }

    // Validate Observer 2 if provided/changed
    if (targetObs2Id) {
      const eligibility2 = await calculateSlotEligibility(deptId, day.trim(), periodNum, className, 2, targetObs1Id, targetObs2Id);
      const teacher2Eligibility = eligibility2.find(t => t.teacher_id === targetObs2Id);

      if (!teacher2Eligibility) {
        return res.status(400).json({ error: 'Selected Observer 2 teacher not found in this department.' });
      }

      if (!teacher2Eligibility.is_eligible) {
        return res.status(400).json({
          error: `⚠️ Observer Assignment Not Allowed\n\n${teacher2Eligibility.teacher_name} cannot be assigned as Observer 2:\n${teacher2Eligibility.hard_block_reason}.\n\nPlease select another eligible teacher.`,
          code: teacher2Eligibility.hard_block_code,
          reason: teacher2Eligibility.hard_block_reason
        });
      }

      updates.push({
        slot_number: 2,
        new_teacher_id: targetObs2Id,
        new_teacher_name: teacher2Eligibility.teacher_name,
        prev_teacher_id: existingSlot2 ? existingSlot2.observer_teacher_id : null,
        prev_teacher_name: existingSlot2 ? existingSlot2.current_observer_name : 'Unassigned',
        is_changed: !existingSlot2 || existingSlot2.observer_teacher_id !== targetObs2Id
      });
    }

    // Fetch timetable slot & class teacher for reference
    const timetableSlot = await db.get(`
      SELECT * FROM teacher_selection_timetable
      WHERE department_id = $1 AND day = $2 AND period = $3 AND LOWER(class_name) = LOWER($4)
    `, [deptId, day.trim(), periodNum, className]);

    const teachingSelection = await db.get(`
      SELECT * FROM teacher_selections
      WHERE department_id = $1 AND day = $2 AND period = $3 AND LOWER(class_name) = LOWER($4)
    `, [deptId, day.trim(), periodNum, className]);

    const subjectName = teachingSelection ? teachingSelection.subject : (timetableSlot ? timetableSlot.subject : 'General');
    const classTeacherId = teachingSelection ? teachingSelection.teacher_id : null;
    const timetableId = timetableSlot ? timetableSlot.id : null;
    const currentScheduleStatus = latestGen.status || 'locked';

    // Apply updates strictly for the modified slots
    for (const update of updates) {
      if (!update.is_changed) continue;

      const existingSlotRecord = update.slot_number === 1 ? existingSlot1 : existingSlot2;

      if (existingSlotRecord) {
        // Update existing record in observer_duty_allocations
        await db.run(`
          UPDATE observer_duty_allocations
          SET observer_teacher_id = $1, allocation_type = 'manual', updated_at = CURRENT_TIMESTAMP
          WHERE id = $2
        `, [update.new_teacher_id, existingSlotRecord.id]);
      } else {
        // Insert new record in observer_duty_allocations if slot was empty
        await db.run(`
          INSERT INTO observer_duty_allocations (
            department_id, day, period, timetable_id, class_name, subject,
            class_teacher_id, observer_teacher_id, observer_slot_number, allocation_type, status, generation_version
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'manual', $10, $11)
        `, [
          deptId, day.trim(), periodNum, timetableId, className, subjectName,
          classTeacherId, update.new_teacher_id, update.slot_number, currentScheduleStatus, version
        ]);
      }

      // Record in observer_manual_assignments
      await db.run(`
        INSERT INTO observer_manual_assignments (department_id, day, period, class_name, teacher_id, is_leader, reason, assigned_by)
        VALUES ($1, $2, $3, $4, $5, false, $6, $7)
      `, [deptId, day.trim(), periodNum, className, update.new_teacher_id, reason || 'Admin Manual Observer Reassignment', admin_id || null]);

      // Record in observer_audit_logs with full details
      const auditDetails = {
        department: dept.name,
        department_id: deptId,
        day: day.trim(),
        period: `P${periodNum}`,
        class_name: className,
        subject: subjectName,
        observer_position: `Observer ${update.slot_number}`,
        previous_observer: update.prev_teacher_name,
        previous_observer_id: update.prev_teacher_id,
        new_observer: update.new_teacher_name,
        new_observer_id: update.new_teacher_id,
        reason: reason || 'Admin Manual Reassignment',
        schedule_status: currentScheduleStatus,
        generation_version: version,
        changed_by: admin_name || 'Admin',
        server_timestamp: new Date().toISOString()
      };

      await logObserverAction(
        admin_id,
        admin_name || 'Admin',
        `Observer Assignment Updated (Manual Admin Edit: ${className} P${periodNum} Observer ${update.slot_number})`,
        auditDetails,
        deptId
      );
    }

    invalidateCache(`dept_obs_`);

    res.json({
      success: true,
      message: 'Observer Assignment Updated Successfully',
      department_id: deptId,
      day: day.trim(),
      period: periodNum,
      class_name: className,
      schedule_status: currentScheduleStatus,
      updates
    });
  } catch (err) {
    console.error('Observer Manual Edit Error:', err);
    res.status(500).json({ error: err.message });
  }
});

// 8.15 OBSERVER AUDIT LOGS
router.get('/api/observer/audit-logs', async (req, res) => {
  try {
    const deptId = req.query.department_id ? parseInt(req.query.department_id) : null;
    let sql = `
      SELECT al.*, COALESCE(d.name, 'MEDIA') as department_name
      FROM observer_audit_logs al
      LEFT JOIN departments d ON al.department_id = d.id
    `;
    const params = [];
    if (deptId && !isNaN(deptId)) {
      params.push(deptId);
      sql += ` WHERE al.department_id = $1`;
    }
    sql += ` ORDER BY al.created_at DESC LIMIT 100`;

    const logs = await db.all(sql, params);
    res.json(logs);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 8.14 CSV EXPORT FOR OBSERVER SYSTEM
router.get('/api/observer/export/:type', async (req, res) => {
  const { type } = req.params;
  const deptId = req.query.department_id ? parseInt(req.query.department_id) : 1;

  try {
    const [dept, latestGen] = await Promise.all([
      db.get(`SELECT name FROM departments WHERE id = $1`, [deptId]),
      db.get(`SELECT * FROM observer_generation WHERE department_id = $1 ORDER BY generation_version DESC, id DESC LIMIT 1`, [deptId])
    ]);

    const deptName = dept ? dept.name : 'MEDIA';
    const version = latestGen ? latestGen.generation_version : 1;

    if (type === 'schedule') {
      const rows = await db.all(`
        SELECT 
          a.day, 
          a.period, 
          COALESCE(t.time_slot, '') as time_slot,
          a.class_name, 
          a.subject, 
          COALESCE(u_teacher.full_name, 'Unassigned') as class_teacher,
          a.observer_slot_number,
          u_obs.full_name as observer_name
        FROM observer_duty_allocations a
        JOIN users u_obs ON a.observer_teacher_id = u_obs.id
        LEFT JOIN users u_teacher ON a.class_teacher_id = u_teacher.id
        LEFT JOIN teacher_selection_timetable t ON a.timetable_id = t.id
        WHERE a.department_id = $1 AND a.generation_version = $2
        ORDER BY 
          CASE a.day 
            WHEN 'Sunday' THEN 1 
            WHEN 'Monday' THEN 2 
            WHEN 'Tuesday' THEN 3 
            WHEN 'Wednesday' THEN 4 
            WHEN 'Thursday' THEN 5 
            WHEN 'Friday' THEN 6 
            WHEN 'Saturday' THEN 7 
            ELSE 8 
          END, a.period ASC, a.class_name ASC, a.observer_slot_number ASC
      `, [deptId, version]);

      let csv = 'Department,Day,Period,Time Slot,Class,Subject,Class Teacher,Observer Slot,Observer Teacher\n';
      rows.forEach(r => {
        csv += `"${deptName}","${r.day}","P${r.period}","${r.time_slot}","${r.class_name}","${r.subject}","${r.class_teacher}","Observer ${r.observer_slot_number}","${r.observer_name}"\n`;
      });

      res.setHeader('Content-Type', 'text/csv');
      res.setHeader('Content-Disposition', `attachment; filename="${deptName}_Observer_Schedule.csv"`);
      return res.send(csv);
    }

    if (type === 'balance') {
      const teachers = await db.all(`SELECT id, full_name, username, phone FROM users WHERE role = 'teacher' AND department_id = $1 ORDER BY full_name ASC`, [deptId]);
      const teachingCounts = await db.all(`SELECT teacher_id, count(*)::int as count FROM teacher_selections WHERE department_id = $1 GROUP BY teacher_id`, [deptId]);
      const obsCounts = await db.all(`SELECT observer_teacher_id as teacher_id, count(*)::int as count FROM observer_duty_allocations WHERE department_id = $1 AND generation_version = $2 GROUP BY observer_teacher_id`, [deptId, version]);

      const tMap = new Map();
      teachingCounts.forEach(t => tMap.set(t.teacher_id, t.count));
      const oMap = new Map();
      obsCounts.forEach(o => oMap.set(o.teacher_id, o.count));

      let csv = 'Department,Teacher Name,Username,Phone,Teaching Duties,Observer Duties,Total Duties\n';
      teachers.forEach(t => {
        const teaching = tMap.get(t.id) || 0;
        const observer = oMap.get(t.id) || 0;
        csv += `"${deptName}","${t.full_name}","${t.username}","${t.phone || ''}",${teaching},${observer},${teaching + observer}\n`;
      });

      res.setHeader('Content-Type', 'text/csv');
      res.setHeader('Content-Disposition', `attachment; filename="${deptName}_Teacher_Duty_Balance.csv"`);
      return res.send(csv);
    }

    res.status(400).json({ error: 'Invalid export type. Supported: schedule, balance' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// =========================================================================
// 10. TEACHER PORTAL: TODAY'S SCHEDULE, ONGOING/NEXT PERIOD & OBSERVER VIEW
// =========================================================================

// 10.1 TEACHER: MY CLASS OBSERVERS (WHO IS OBSERVING MY TEACHING PERIODS)
router.get('/api/teaching/teacher/class-observers', async (req, res) => {
  try {
    const teacherId = req.query.teacher_id ? parseInt(req.query.teacher_id) : null;
    if (!teacherId) {
      return res.status(400).json({ success: false, error: 'Teacher ID is required.' });
    }

    // 1. Authenticate Teacher & Enforce Department Membership
    const teacher = await db.get(`
      SELECT id, full_name, username, phone, email, department_id, is_active 
      FROM users 
      WHERE id = $1 AND role = 'teacher' AND COALESCE(is_active, true) = true
    `, [teacherId]);

    if (!teacher) {
      return res.status(404).json({ success: false, error: 'Teacher not found or inactive.' });
    }

    const deptId = teacher.department_id || 1;

    // 2. Fetch Department Info & Settings & Latest Observer Generation
    const [dept, latestObserverGen, periodSettings] = await Promise.all([
      db.get(`SELECT id, name, code, active_days FROM departments WHERE id = $1`, [deptId]),
      db.get(`SELECT * FROM observer_generation WHERE department_id = $1 ORDER BY generation_version DESC, id DESC LIMIT 1`, [deptId]),
      db.all(`SELECT day, period, time_slot, is_enabled FROM teacher_selection_period_settings WHERE department_id = $1`, [deptId])
    ]);

    const isObserverLocked = Boolean(latestObserverGen && latestObserverGen.status === 'locked');
    const observerVersion = latestObserverGen ? latestObserverGen.generation_version : 1;

    // 3. Fetch this Teacher's Teaching Periods (Canonical selections)
    const teachingSelections = await db.all(`
      SELECT ts.id, ts.day, ts.period, ts.class_name, ts.subject, t.time_slot, ts.selected_at
      FROM teacher_selections ts
      LEFT JOIN teacher_selection_timetable t ON ts.timetable_id = t.id
      WHERE ts.teacher_id = $1 AND ts.department_id = $2
      ORDER BY 
        CASE ts.day 
          WHEN 'Sunday' THEN 1 WHEN 'Monday' THEN 2 WHEN 'Tuesday' THEN 3 
          WHEN 'Wednesday' THEN 4 WHEN 'Thursday' THEN 5 WHEN 'Friday' THEN 6 
          WHEN 'Saturday' THEN 7 ELSE 8 
        END, ts.period ASC, ts.class_name ASC
    `, [teacherId, deptId]);

    // 4. Fetch Canonical Department Observer Duty Allocations for this generation version
    const deptAllocations = latestObserverGen ? await db.all(`
      SELECT a.day, a.period, a.class_name, a.observer_slot_number, a.observer_teacher_id, 
             u_obs.full_name as observer_teacher_name, u_obs.phone as observer_phone, u_obs.email as observer_email
      FROM observer_duty_allocations a
      JOIN users u_obs ON a.observer_teacher_id = u_obs.id
      WHERE a.department_id = $1 AND a.generation_version = $2
      ORDER BY a.observer_slot_number ASC
    `, [deptId, observerVersion]) : [];

    // Map observer allocations by key: `${day}_${period}_${class_name.toLowerCase()}`
    const observerMap = new Map();
    deptAllocations.forEach(oa => {
      const k = `${oa.day}_${oa.period}_${(oa.class_name || '').trim().toLowerCase()}`;
      if (!observerMap.has(k)) observerMap.set(k, { obs1: null, obs2: null });
      const entry = observerMap.get(k);
      if (oa.observer_slot_number === 1) {
        entry.obs1 = {
          id: oa.observer_teacher_id,
          name: oa.observer_teacher_name,
          phone: oa.observer_phone || '',
          email: oa.observer_email || ''
        };
      } else if (oa.observer_slot_number === 2) {
        entry.obs2 = {
          id: oa.observer_teacher_id,
          name: oa.observer_teacher_name,
          phone: oa.observer_phone || '',
          email: oa.observer_email || ''
        };
      }
    });

    // 5. Current Server Time & Day in IST (+05:30)
    const nowUtc = new Date();
    const istOffset = 5.5 * 60 * 60 * 1000;
    const nowIst = new Date(nowUtc.getTime() + istOffset);
    const dayNames = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
    const currentDay = dayNames[nowIst.getUTCDay()];
    const currentHour = nowIst.getUTCHours();
    const currentMin = nowIst.getUTCMinutes();
    const currentTimeInMinutes = currentHour * 60 + currentMin;

    // Helper: Compute period times and status
    function getPeriodInfo(periodNum, day) {
      const ps = (periodSettings || []).find(p => p.day === day && p.period === periodNum);
      const defaultTime = STANDARD_PERIOD_TIMES[periodNum];
      const timeSlot = ps && ps.time_slot ? ps.time_slot : (defaultTime?.label || `Period ${periodNum}`);
      let startTime = defaultTime?.start || '';
      let endTime = defaultTime?.end || '';

      if (ps && ps.time_slot && ps.time_slot.includes('–')) {
        const parts = ps.time_slot.split('–');
        if (parts.length === 2) {
          startTime = parts[0].trim();
          endTime = parts[1].trim();
        }
      } else if (ps && ps.time_slot && ps.time_slot.includes('-')) {
        const parts = ps.time_slot.split('-');
        if (parts.length === 2) {
          startTime = parts[0].trim();
          endTime = parts[1].trim();
        }
      }

      let startMin = 0, endMin = 0;
      if (defaultTime) {
        const [sh, sm] = defaultTime.start.split(':').map(Number);
        const [eh, em] = defaultTime.end.split(':').map(Number);
        startMin = sh * 60 + sm;
        endMin = eh * 60 + em;
      }

      let status = 'UPCOMING';
      const isToday = (day === currentDay);
      if (isToday) {
        if (currentTimeInMinutes >= startMin && currentTimeInMinutes < endMin) {
          status = 'LIVE_NOW';
        } else if (currentTimeInMinutes >= endMin) {
          status = 'COMPLETED';
        } else {
          status = 'UPCOMING';
        }
      } else {
        status = 'SCHEDULED';
      }

      return { timeSlot, startTime, endTime, status, isToday };
    }

    // 6. Build the Complete Class Observers Schedule List
    const schedule = teachingSelections.map(ts => {
      const pInfo = getPeriodInfo(ts.period, ts.day);
      const k = `${ts.day}_${ts.period}_${(ts.class_name || '').trim().toLowerCase()}`;
      const observers = observerMap.get(k) || { obs1: null, obs2: null };

      return {
        id: ts.id,
        day: ts.day,
        period: ts.period,
        class_name: ts.class_name,
        subject: ts.subject || 'General',
        time_slot: ts.time_slot || pInfo.timeSlot,
        start_time: pInfo.startTime,
        end_time: pInfo.endTime,
        is_today: pInfo.isToday,
        status: pInfo.status,
        observer_1: observers.obs1,
        observer_2: observers.obs2,
        has_observer_1: Boolean(observers.obs1),
        has_observer_2: Boolean(observers.obs2),
        is_fully_assigned: Boolean(observers.obs1 && observers.obs2)
      };
    });

    const activeDaysList = (dept && dept.active_days) ? dept.active_days.split(',').map(s => s.trim()) : ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

    res.json({
      success: true,
      teacher: {
        id: teacher.id,
        name: teacher.full_name,
        username: teacher.username,
        phone: teacher.phone,
        department_id: deptId,
        department_name: dept ? dept.name : 'MEDIA',
        department_code: dept ? dept.code : 'MED'
      },
      department_id: deptId,
      department_name: dept ? dept.name : 'MEDIA',
      is_observer_locked: isObserverLocked,
      has_observer_generation: Boolean(latestObserverGen),
      current_day: currentDay,
      active_days: activeDaysList,
      schedule
    });
  } catch (err) {
    console.error('Teacher Class Observers Error:', err);
    res.status(500).json({ success: false, error: err.message });
  }
});

router.get(['/api/teaching/teacher/today-schedule', '/api/teaching/teacher/duty-overview'], async (req, res) => {
  try {
    const teacherId = req.query.teacher_id ? parseInt(req.query.teacher_id) : null;
    if (!teacherId) {
      return res.status(400).json({ error: 'Teacher ID is required.' });
    }

    // 1. Fetch Teacher Info & Department
    const teacher = await db.get(`SELECT id, full_name, username, phone, email, department_id, is_active FROM users WHERE id = $1 AND role = 'teacher'`, [teacherId]);
    if (!teacher) {
      return res.status(404).json({ error: 'Teacher not found.' });
    }

    const deptId = teacher.department_id || 1;

    // 2. Fetch Department Info & Settings in Parallel
    const [dept, selectionSettings, latestObserverGen, leaderRecord, periodSettings, timetableAll] = await Promise.all([
      db.get(`SELECT id, name, code, active_days FROM departments WHERE id = $1`, [deptId]),
      db.get(`SELECT is_locked FROM teacher_selection_settings WHERE department_id = $1 ORDER BY id DESC LIMIT 1`, [deptId]),
      db.get(`SELECT * FROM observer_generation WHERE department_id = $1 ORDER BY generation_version DESC, id DESC LIMIT 1`, [deptId]),
      db.get(`SELECT * FROM department_observer_leaders WHERE department_id = $1 AND teacher_id = $2 AND status = 'active'`, [deptId, teacherId]),
      db.all(`SELECT day, period, time_slot, is_enabled FROM teacher_selection_period_settings WHERE department_id = $1`, [deptId]),
      db.all(`
        SELECT t.id, t.day, t.period, t.class_name, t.subject, t.time_slot,
               ts.teacher_id as assigned_teacher_id, u.full_name as assigned_teacher_name
        FROM teacher_selection_timetable t
        LEFT JOIN teacher_selections ts ON ts.timetable_id = t.id
        LEFT JOIN users u ON ts.teacher_id = u.id
        WHERE t.department_id = $1 AND t.status = 'active'
      `, [deptId])
    ]);

    const isFinalScheduleReady = Boolean(selectionSettings && selectionSettings.is_locked);
    const isObserverLocked = Boolean(latestObserverGen && latestObserverGen.status === 'locked');
    const isLeader = Boolean(leaderRecord);
    const observerVersion = latestObserverGen ? latestObserverGen.generation_version : 1;

    // 3. Fetch Teacher's Teaching Selections
    const teachingSelections = await db.all(`
      SELECT ts.id, ts.day, ts.period, ts.class_name, ts.subject, t.time_slot, ts.selected_at
      FROM teacher_selections ts
      LEFT JOIN teacher_selection_timetable t ON ts.timetable_id = t.id
      WHERE ts.teacher_id = $1 AND ts.department_id = $2
      ORDER BY 
        CASE ts.day 
          WHEN 'Sunday' THEN 1 WHEN 'Monday' THEN 2 WHEN 'Tuesday' THEN 3 
          WHEN 'Wednesday' THEN 4 WHEN 'Thursday' THEN 5 WHEN 'Friday' THEN 6 
          WHEN 'Saturday' THEN 7 ELSE 8 
        END, ts.period ASC
    `, [teacherId, deptId]);

    // 4. Fetch Teacher's Locked Observer Duty Allocations & All Dept Observer Allocations (for co-observer lookup)
    const observerAllocations = isObserverLocked ? await db.all(`
      SELECT a.id, a.day, a.period, a.class_name, a.subject, a.observer_slot_number,
             a.class_teacher_id, u_teacher.full_name as class_teacher_name,
             t.time_slot
      FROM observer_duty_allocations a
      LEFT JOIN users u_teacher ON a.class_teacher_id = u_teacher.id
      LEFT JOIN teacher_selection_timetable t ON a.timetable_id = t.id
      WHERE a.observer_teacher_id = $1 AND a.department_id = $2 AND a.generation_version = $3 AND a.status = 'locked'
      ORDER BY 
        CASE a.day 
          WHEN 'Sunday' THEN 1 WHEN 'Monday' THEN 2 WHEN 'Tuesday' THEN 3 
          WHEN 'Wednesday' THEN 4 WHEN 'Thursday' THEN 5 WHEN 'Friday' THEN 6 
          WHEN 'Saturday' THEN 7 ELSE 8 
        END, a.period ASC
    `, [teacherId, deptId, observerVersion]) : [];

    const allDeptObserverAllocations = isObserverLocked ? await db.all(`
      SELECT a.day, a.period, a.class_name, a.observer_slot_number, a.observer_teacher_id, u_obs.full_name as observer_teacher_name
      FROM observer_duty_allocations a
      JOIN users u_obs ON a.observer_teacher_id = u_obs.id
      WHERE a.department_id = $1 AND a.generation_version = $2 AND a.status = 'locked'
    `, [deptId, observerVersion]) : [];

    // Map co-observers: key: `${day}_${period}_${className.toLowerCase()}`
    const coObserverMap = new Map();
    (allDeptObserverAllocations || []).forEach(oa => {
      const k = `${oa.day}_${oa.period}_${oa.class_name.trim().toLowerCase()}`;
      if (!coObserverMap.has(k)) coObserverMap.set(k, { slot1: null, slot2: null });
      const entry = coObserverMap.get(k);
      if (oa.observer_slot_number === 1) entry.slot1 = { id: oa.observer_teacher_id, name: oa.observer_teacher_name };
      if (oa.observer_slot_number === 2) entry.slot2 = { id: oa.observer_teacher_id, name: oa.observer_teacher_name };
    });

    function getCoObserverFor(day, period, className, currentTeacherId) {
      const k = `${day}_${period}_${(className || '').trim().toLowerCase()}`;
      const entry = coObserverMap.get(k);
      if (!entry) return null;
      if (entry.slot1 && entry.slot1.id === currentTeacherId) {
        return entry.slot2 ? entry.slot2.name : null;
      }
      if (entry.slot2 && entry.slot2.id === currentTeacherId) {
        return entry.slot1 ? entry.slot1.name : null;
      }
      return null;
    }

    // 5. Fetch Manual Leader Assignments if any
    const manualAssignments = await db.all(`
      SELECT ma.*, t.time_slot, u_teacher.full_name as class_teacher_name
      FROM observer_manual_assignments ma
      LEFT JOIN teacher_selection_timetable t ON (t.department_id = ma.department_id AND t.day = ma.day AND t.period = ma.period AND LOWER(t.class_name) = LOWER(ma.class_name))
      LEFT JOIN teacher_selections ts ON ts.timetable_id = t.id
      LEFT JOIN users u_teacher ON ts.teacher_id = u_teacher.id
      WHERE ma.teacher_id = $1 AND ma.department_id = $2
    `, [teacherId, deptId]);

    // Map all timetable slots for fast class teacher lookup: key: `${day}_${period}_${className.toLowerCase()}`
    const classTeacherLookupMap = new Map();
    (timetableAll || []).forEach(t => {
      const k = `${t.day}_${t.period}_${t.class_name.trim().toLowerCase()}`;
      classTeacherLookupMap.set(k, {
        teacher_id: t.assigned_teacher_id,
        teacher_name: t.assigned_teacher_name || 'Unassigned',
        subject: t.subject,
        time_slot: t.time_slot
      });
    });

    // 6. Current Server Time & Day in IST (+05:30)
    const nowUtc = new Date();
    const istOffset = 5.5 * 60 * 60 * 1000;
    const nowIst = new Date(nowUtc.getTime() + istOffset);
    const dayNames = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
    const currentDay = dayNames[nowIst.getUTCDay()];
    const currentHour = nowIst.getUTCHours();
    const currentMin = nowIst.getUTCMinutes();
    const currentTimeInMinutes = currentHour * 60 + currentMin;

    // Helper: Parse period times
    function getPeriodTimes(periodNum, day) {
      const ps = (periodSettings || []).find(p => p.day === day && p.period === periodNum);
      let timeLabel = ps && ps.time_slot ? ps.time_slot : (STANDARD_PERIOD_TIMES[periodNum]?.label || `P${periodNum}`);
      let startMin = 0, endMin = 0;

      if (STANDARD_PERIOD_TIMES[periodNum]) {
        const [sh, sm] = STANDARD_PERIOD_TIMES[periodNum].start.split(':').map(Number);
        const [eh, em] = STANDARD_PERIOD_TIMES[periodNum].end.split(':').map(Number);
        startMin = sh * 60 + sm;
        endMin = eh * 60 + em;
      }

      if (ps && ps.time_slot && ps.time_slot.includes('–')) {
        const parts = ps.time_slot.split('–').map(s => s.trim());
        if (parts.length === 2) {
          function parseTimeString(tStr) {
            let isPm = tStr.toUpperCase().includes('PM');
            let isAm = tStr.toUpperCase().includes('AM');
            let clean = tStr.replace(/AM|PM/gi, '').trim();
            const [hStr, mStr] = clean.split(':');
            let h = parseInt(hStr) || 0;
            let m = parseInt(mStr) || 0;
            if (isPm && h < 12) h += 12;
            if (isAm && h === 12) h = 0;
            if (!isAm && !isPm && h >= 1 && h <= 5) h += 12;
            return h * 60 + m;
          }
          const parsedStart = parseTimeString(parts[0]);
          const parsedEnd = parseTimeString(parts[1]);
          if (parsedStart > 0 && parsedEnd > parsedStart) {
            startMin = parsedStart;
            endMin = parsedEnd;
          }
        }
      }

      function formatMinutesToAmPm(mins) {
        let h = Math.floor(mins / 60);
        let m = mins % 60;
        let ampm = h >= 12 ? 'PM' : 'AM';
        let dispH = h % 12;
        if (dispH === 0) dispH = 12;
        let dispM = m < 10 ? `0${m}` : `${m}`;
        return `${dispH}:${dispM} ${ampm}`;
      }

      const formattedTimeSlot = `${formatMinutesToAmPm(startMin)} – ${formatMinutesToAmPm(endMin)}`;

      return {
        period: periodNum,
        time_slot: timeLabel,
        formatted_time_slot: formattedTimeSlot,
        start_minutes: startMin,
        end_minutes: endMin
      };
    }

    // 7. Determine 7-Day Complete Movement Schedule & Detect Today's Periods
    const allMovement = [];
    const ALL_DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
    let detectedOngoingPeriod = null;

    ALL_DAYS.forEach(dayName => {
      for (let p = 1; p <= 9; p++) {
        const periodMeta = getPeriodTimes(p, dayName);
        const isTodayDay = (dayName === currentDay);
        const isOngoing = isTodayDay && (currentTimeInMinutes >= periodMeta.start_minutes && currentTimeInMinutes < periodMeta.end_minutes);

        // Check duties
        const manualDuty = manualAssignments.find(ma => ma.day === dayName && ma.period === p);
        const obsDuty = observerAllocations.find(oa => oa.day === dayName && oa.period === p);
        const teachDuty = teachingSelections.find(ts => ts.day === dayName && ts.period === p);

        let dutyType = 'FREE';
        let roleLabel = 'Free Period';
        let className = null;
        let subject = null;
        let classTeacherName = null;
        let coObserverName = null;
        let isManual = false;
        let observerSlot = null;

        if (manualDuty) {
          dutyType = 'MANUAL_OBSERVER';
          roleLabel = 'Manually Assigned Observer Duty';
          className = manualDuty.class_name;
          subject = manualDuty.subject || 'Observation';
          classTeacherName = manualDuty.class_teacher_name || classTeacherLookupMap.get(`${dayName}_${p}_${manualDuty.class_name.toLowerCase()}`)?.teacher_name || 'Class Teacher';
          coObserverName = getCoObserverFor(dayName, p, manualDuty.class_name, teacherId);
          isManual = true;
        } else if (obsDuty) {
          dutyType = 'OBSERVER';
          roleLabel = 'Observer Duty';
          className = obsDuty.class_name;
          subject = obsDuty.subject;
          classTeacherName = obsDuty.class_teacher_name || classTeacherLookupMap.get(`${dayName}_${p}_${obsDuty.class_name.toLowerCase()}`)?.teacher_name || 'Class Teacher';
          coObserverName = getCoObserverFor(dayName, p, obsDuty.class_name, teacherId);
          observerSlot = obsDuty.observer_slot_number;
        } else if (teachDuty) {
          dutyType = 'TEACHING';
          roleLabel = 'Teaching';
          className = teachDuty.class_name;
          subject = teachDuty.subject;
          classTeacherName = teacher.full_name;
        } else if (isLeader) {
          dutyType = 'LEADER_STANDBY';
          roleLabel = 'Leader / Standby';
        }

        const slotObj = {
          period: p,
          day: dayName,
          time_slot: periodMeta.formatted_time_slot,
          raw_time_slot: periodMeta.time_slot,
          start_minutes: periodMeta.start_minutes,
          end_minutes: periodMeta.end_minutes,
          is_ongoing: isOngoing,
          duty_type: dutyType,
          role: dutyType,
          role_label: roleLabel,
          class_name: className,
          subject,
          class_teacher_name: classTeacherName,
          co_observer_name: coObserverName,
          observer_slot: observerSlot,
          is_manual: isManual
        };

        allMovement.push(slotObj);

        if (isTodayDay && isOngoing && !detectedOngoingPeriod) {
          detectedOngoingPeriod = slotObj;
        }
      }
    });

    const periodsToday = allMovement.filter(m => m.day === currentDay);
    const ongoingPeriod = detectedOngoingPeriod || null;

    // NEXT PERIOD: STRICTLY the immediately following school period
    let nextPeriod = null;
    if (ongoingPeriod && ongoingPeriod.period < 9) {
      nextPeriod = periodsToday.find(p => p.period === ongoingPeriod.period + 1) || null;
    } else if (!ongoingPeriod) {
      if (periodsToday.length > 0 && currentTimeInMinutes < periodsToday[0].start_minutes) {
        nextPeriod = periodsToday[0];
      } else {
        nextPeriod = null;
      }
    }

    // ONGOING OBSERVER DUTY (Prominent live card)
    const ongoingObserverDuty = (ongoingPeriod && (ongoingPeriod.duty_type === 'OBSERVER' || ongoingPeriod.duty_type === 'MANUAL_OBSERVER'))
      ? {
          period: ongoingPeriod.period,
          time_slot: ongoingPeriod.time_slot,
          class_name: ongoingPeriod.class_name,
          subject: ongoingPeriod.subject,
          class_teacher_name: ongoingPeriod.class_teacher_name,
          co_observer_name: ongoingPeriod.co_observer_name,
          role_label: 'OBSERVER',
          is_manual: ongoingPeriod.is_manual
        }
      : null;

    // NEXT OBSERVER DUTY (Next upcoming observer slot)
    let nextObserverDuty = null;
    const currentPeriodNum = ongoingPeriod ? ongoingPeriod.period : (periodsToday.length > 0 && currentTimeInMinutes < periodsToday[0].start_minutes ? 0 : 9);
    const upcomingTodayObserverSlots = periodsToday.filter(p => p.period > currentPeriodNum && (p.duty_type === 'OBSERVER' || p.duty_type === 'MANUAL_OBSERVER'));

    if (upcomingTodayObserverSlots.length > 0) {
      const targetSlot = upcomingTodayObserverSlots[0];
      const minsRemaining = Math.max(0, targetSlot.start_minutes - currentTimeInMinutes);
      let startsInLabel = minsRemaining > 60 ? `${Math.floor(minsRemaining / 60)}h ${minsRemaining % 60}m` : `${minsRemaining} mins`;

      nextObserverDuty = {
        day: targetSlot.day,
        period: targetSlot.period,
        time_slot: targetSlot.time_slot,
        class_name: targetSlot.class_name,
        subject: targetSlot.subject,
        class_teacher_name: targetSlot.class_teacher_name,
        co_observer_name: targetSlot.co_observer_name,
        starts_in_minutes: minsRemaining,
        starts_in_label: startsInLabel
      };
    } else {
      // Look for first observer slot on next available day
      const futureObserverSlots = allMovement.filter(p => p.day !== currentDay && (p.duty_type === 'OBSERVER' || p.duty_type === 'MANUAL_OBSERVER'));
      if (futureObserverSlots.length > 0) {
        const targetSlot = futureObserverSlots[0];
        nextObserverDuty = {
          day: targetSlot.day,
          period: targetSlot.period,
          time_slot: targetSlot.time_slot,
          class_name: targetSlot.class_name,
          subject: targetSlot.subject,
          class_teacher_name: targetSlot.class_teacher_name,
          co_observer_name: targetSlot.co_observer_name,
          starts_in_minutes: null,
          starts_in_label: `${targetSlot.day} P${targetSlot.period}`
        };
      }
    }

    // TODAY'S OBSERVER DUTIES LIST
    const todayObserverDuties = periodsToday
      .filter(p => p.duty_type === 'OBSERVER' || p.duty_type === 'MANUAL_OBSERVER')
      .map(p => {
        let status = 'UPCOMING';
        if (p.is_ongoing) status = 'ONGOING';
        else if (currentTimeInMinutes >= p.end_minutes) status = 'COMPLETED';

        return {
          id: p.period,
          period: p.period,
          time_slot: p.time_slot,
          class_name: p.class_name,
          subject: p.subject,
          class_teacher_name: p.class_teacher_name,
          co_observer_name: p.co_observer_name,
          observer_slot: p.observer_slot,
          is_manual: p.is_manual,
          is_ongoing: p.is_ongoing,
          status
        };
      });

    // FULL OBSERVER DUTY LIST (All Days)
    const fullObserverSchedule = observerAllocations.map(oa => {
      const pMeta = getPeriodTimes(oa.period, oa.day);
      return {
        id: oa.id,
        day: oa.day,
        period: oa.period,
        time_slot: pMeta.formatted_time_slot,
        class_name: oa.class_name,
        subject: oa.subject,
        class_teacher_name: oa.class_teacher_name || 'Class Teacher',
        co_observer_name: getCoObserverFor(oa.day, oa.period, oa.class_name, teacherId),
        observer_slot: oa.observer_slot_number,
        duty_type: 'Regular Observer',
        status: isObserverLocked ? 'Official' : 'Draft'
      };
    });

    res.json({
      success: true,
      teacher: {
        id: teacher.id,
        full_name: teacher.full_name,
        username: teacher.username,
        email: teacher.email,
        phone: teacher.phone,
        department_id: deptId,
        department_name: dept ? dept.name : 'MEDIA',
        is_leader: isLeader,
        leader_role: isLeader ? 'Department Leader (Standby / Control Person)' : null
      },
      department_name: dept ? dept.name : 'MEDIA',
      active_days: (dept && dept.active_days) ? dept.active_days : 'Sunday,Monday,Tuesday,Wednesday,Thursday,Friday,Saturday',
      today_day: currentDay,
      today_date: nowIst.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }),
      server_time: {
        iso: nowUtc.toISOString(),
        ist_time: nowIst.toTimeString().split(' ')[0],
        current_day: currentDay,
        current_minutes: currentTimeInMinutes,
        formatted_time: `${currentHour % 12 || 12}:${currentMin < 10 ? '0' : ''}${currentMin} ${currentHour >= 12 ? 'PM' : 'AM'}`
      },
      is_ready: isFinalScheduleReady,
      observer_locked: isObserverLocked,
      is_leader: isLeader,
      readiness: {
        is_final_schedule_ready: isFinalScheduleReady,
        is_observer_locked: isObserverLocked,
        schedule_message: isFinalScheduleReady ? 'Official Final Schedule Ready' : 'SCHEDULE NOT AVAILABLE: Your schedule is being finalized by the administrator. Please check back later.',
        observer_message: isObserverLocked ? 'Official Observer Schedule Active' : 'OBSERVER SCHEDULE NOT AVAILABLE: Your observer duty schedule is being finalized by the administrator.'
      },
      ongoing_period: ongoingPeriod,
      next_period: nextPeriod,
      current_duty_status: {
        role: ongoingPeriod ? ongoingPeriod.role_label : (isLeader ? 'Leader Standby' : 'Free Period'),
        duty_type: ongoingPeriod ? ongoingPeriod.duty_type : (isLeader ? 'LEADER_STANDBY' : 'FREE'),
        period_label: ongoingPeriod ? `Period ${ongoingPeriod.period} (${ongoingPeriod.time_slot})` : 'No Active Period',
        assignment_summary: ongoingPeriod ? (ongoingPeriod.duty_type === 'TEACHING' ? `Teaching in ${ongoingPeriod.class_name} (${ongoingPeriod.subject})` : (ongoingPeriod.duty_type === 'OBSERVER' ? `Observer in ${ongoingPeriod.class_name} (Teacher: ${ongoingPeriod.class_teacher_name})` : 'Standby / Support')) : (isLeader ? 'On Standby for Operations' : 'Free / Available'),
        leader_label: isLeader ? 'Department Leader (Standby)' : 'Regular Educator'
      },
      ongoing_observer_duty: ongoingObserverDuty,
      next_observer_duty: nextObserverDuty,
      today_observer_duties: todayObserverDuties,
      full_observer_schedule: fullObserverSchedule,
      my_movement: allMovement
    });
  } catch (err) {
    console.error('Teacher Today Schedule API Error:', err);
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;
