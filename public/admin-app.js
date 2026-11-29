'use strict';

const BASE = window.__ADMIN_BASE__;
const $ = (id) => document.getElementById(id);
const tracks = [];

const VIEWS = {
  overview: { title: 'نظرة عامة', subtitle: 'صورة سريعة عن الطلاب والدفعات والحل.' },
  payments: { title: 'الدفعات والتأكيد', subtitle: 'راجع الصورة، وتأكد من وصول الفلوس قبل الموافقة.' },
  codes: { title: 'أكواد التفعيل', subtitle: 'ولّد أكواد تُستخدم مرة واحدة واعرف مين استخدمها.' },
  direct: { title: 'حل مباشر', subtitle: 'سجّل دفع الطالب اللي كلّمك مباشرة.' },
  students: { title: 'الطلاب', subtitle: 'كل الحسابات وحالة الدفع والتقدم.' },
  audit: { title: 'سجل التدقيق', subtitle: 'كل الأحداث اللي حصلت على المنصة.' },
};

let knownPendingIds = null;
let toastTimer = null;
let refreshTimer = null;
let sessionReady = false;
const cache = { students: [], audit: [] };

const labels = {
  pending: 'بانتظار المراجعة',
  approved: 'مفعّل',
  rejected: 'مرفوض',
  replaced: 'مستبدل',
  queued: 'في الانتظار',
  running: 'جاري الحل',
  done: 'خلص',
  error: 'خطأ',
  unused: 'غير مستخدم',
  reserved: 'محجوز لطالب',
  redeemed: 'مُفعّل',
  expired: 'منتهي',
};

const auditLabels = {
  admin_login_success: 'دخول أدمن ناجح',
  admin_login_failed: 'محاولة دخول فاشلة',
  admin_logout: 'خروج أدمن',
  payment_submitted: 'طلب دفع جديد',
  payment_approved: 'موافقة على الدفع',
  payment_rejected: 'رفض الدفع',
  admin_direct_solve: 'حل مباشر من الأدمن',
  code_batch_created: 'توليد أكواد تفعيل',
  code_redeemed: 'تفعيل كود من طالب',
  code_deleted: 'حذف كود تفعيل',
};

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

async function api(path, options = {}) {
  const response = await fetch(`${BASE}${path}`, {
    credentials: 'same-origin',
    ...options,
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || `طلب فاشل (${response.status})`);
  return data;
}

function setError(id, message) {
  const box = $(id);
  box.textContent = message || '';
  box.hidden = !message;
}

function setText(id, value) {
  const node = $(id);
  if (node) node.textContent = String(value ?? '—');
}

function formatDate(value) {
  if (!value) return '—';
  return new Date(value).toLocaleString('ar-EG', { hour12: false });
}

function trackLabel(id) {
  const track = tracks.find((item) => item.id === id);
  return track ? `${track.label} — ${track.courseLabel}` : '—';
}

function makeBadge(status) {
  return el('span', `badge ${status || ''}`, labels[status] || status || '—');
}

function textCell(value) {
  return el('td', '', String(value ?? '—'));
}

function badgeCell(status) {
  const cell = document.createElement('td');
  cell.appendChild(makeBadge(status));
  return cell;
}

function passwordCell(value) {
  const cell = document.createElement('td');
  const wrap = el('div', 'secret-cell');
  const secret = el('code', 'secret-value', value || '—');
  secret.hidden = true;

  const reveal = el('button', 'btn ghost sm', 'إظهار');
  reveal.type = 'button';
  reveal.addEventListener('click', () => {
    secret.hidden = !secret.hidden;
    reveal.textContent = secret.hidden ? 'إظهار' : 'إخفاء';
  });

  const copy = el('button', 'btn soft sm', 'نسخ');
  copy.type = 'button';
  copy.addEventListener('click', () => { void copyValue(value, copy, 'نسخ'); });

  wrap.append(secret, reveal, copy);
  cell.appendChild(wrap);
  return cell;
}

function fillTrackSelects() {
  for (const id of ['directTrack', 'codeTrack']) {
    const select = $(id);
    select.innerHTML = '';
    for (const track of tracks.filter((item) => item.enabled)) {
      const option = document.createElement('option');
      option.value = track.id;
      option.textContent = `${track.label} — ${track.courseLabel}`;
      select.appendChild(option);
    }
  }
}

async function loadTracks() {
  try {
    const response = await fetch('/api/config');
    const data = await response.json();
    tracks.length = 0;
    tracks.push(...(data.tracks || []));
  } catch { /* keep empty labels */ }
  fillTrackSelects();
}

/* --------------------------- ROUTING --------------------------- */

function currentView() {
  const name = String(location.hash || '').replace(/^#/, '');
  return VIEWS[name] ? name : 'overview';
}

function navigate(view, updateHash = true) {
  const name = VIEWS[view] ? view : 'overview';
  for (const key of Object.keys(VIEWS)) {
    const section = $(`view-${key}`);
    section.hidden = key !== name;
    section.classList.toggle('active', key === name);
  }
  for (const button of document.querySelectorAll('.nav-item[data-view]')) {
    button.classList.toggle('active', button.dataset.view === name);
  }
  $('viewTitle').textContent = VIEWS[name].title;
  $('viewSubtitle').textContent = VIEWS[name].subtitle;
  if (updateHash && location.hash !== `#${name}`) location.hash = name;
}

for (const button of document.querySelectorAll('[data-goto]')) {
  button.addEventListener('click', () => navigate(button.dataset.goto));
}
for (const button of document.querySelectorAll('.nav-item[data-view]')) {
  button.addEventListener('click', () => navigate(button.dataset.view));
}
window.addEventListener('hashchange', () => {
  if (sessionReady) navigate(currentView(), false);
});

function showLogin(message) {
  sessionReady = false;
  if (refreshTimer) clearInterval(refreshTimer);
  refreshTimer = null;
  knownPendingIds = null;
  $('newPaymentToast').hidden = true;
  $('navPending').hidden = true;
  $('adminLogin').hidden = false;
  $('adminPanel').hidden = true;
  $('adminLogout').hidden = true;
  setError('loginError', message);
}

function showPanel() {
  $('adminLogin').hidden = true;
  $('adminPanel').hidden = false;
  $('adminLogout').hidden = false;
  sessionReady = true;
}

/* --------------------------- RENDERERS --------------------------- */

function renderRequests(items) {
  const pending = items.filter((item) => item.status === 'pending').length;
  setText('statPending', pending);
  setText('payPendingCount', pending);
  setText('payApprovedCount', items.filter((item) => item.status === 'approved').length);
  setText('payRejectedCount', items.filter((item) => item.status === 'rejected').length);
  setText('payCount', `${items.length} عملية`);
  const navBadge = $('navPending');
  navBadge.textContent = String(pending);
  navBadge.hidden = pending === 0;

  const body = $('requestsBody');
  if (!items.length) {
    body.innerHTML = '<tr><td colspan="11" class="empty">لا توجد طلبات.</td></tr>';
    return;
  }

  body.innerHTML = '';
  for (const item of items) {
    const row = document.createElement('tr');

    const imageCell = document.createElement('td');
    if (item.hasImage) {
      const img = el('img', 'thumb');
      img.alt = 'صورة التحويل';
      img.src = `${BASE}/api/image?id=${encodeURIComponent(item.id)}`;
      imageCell.appendChild(img);
    } else {
      imageCell.appendChild(el('div', 'no-thumb', '—'));
    }

    const student = item.paymentMethod === 'direct'
      ? `${item.studentId} (مباشر)`
      : item.studentId;

    row.append(
      imageCell,
      textCell(student),
      textCell(item.name || '—'),
      passwordCell(item.password || ''),
      textCell(trackLabel(item.track || item.grade)),
      textCell(item.reference || '—'),
      textCell(item.sender || '—'),
      textCell(formatDate(item.createdAt)),
      badgeCell(item.status),
    );

    const noteCell = document.createElement('td');
    const note = document.createElement('input');
    note.type = 'text';
    note.maxLength = 300;
    note.placeholder = 'ملاحظة (اختياري)';
    note.value = item.note || '';
    note.disabled = item.status !== 'pending';
    noteCell.appendChild(note);
    row.appendChild(noteCell);

    const actionCell = document.createElement('td');
    const actions = el('div', 'row-actions');
    const buttons = el('div', 'action-buttons');

    if (item.status === 'pending') {
      const approve = el('button', 'btn approve sm', 'قبول');
      approve.type = 'button';
      approve.addEventListener('click', () => decide(item.id, 'approve', note.value));

      const reject = el('button', 'btn reject sm', 'رفض');
      reject.type = 'button';
      reject.addEventListener('click', () => decide(item.id, 'reject', note.value));

      buttons.append(approve, reject);
    } else if (item.jobStatus) {
      const status = el('span', `badge ${item.jobStatus}`, `${labels[item.jobStatus] || item.jobStatus}${item.completed ? ` · ${item.completed}` : ''}`);
      buttons.appendChild(status);
    } else {
      buttons.textContent = '—';
    }
    actions.appendChild(buttons);
    actionCell.appendChild(actions);
    row.appendChild(actionCell);
    body.appendChild(row);
  }
}

function renderCodes(items) {
  setText('codesCount', `${items.length} كود`);
  const body = $('codesBody');
  if (!items.length) {
    body.innerHTML = '<tr><td colspan="6" class="empty">لا توجد أكواد بعد.</td></tr>';
    return;
  }
  body.innerHTML = '';
  for (const item of items) {
    const row = document.createElement('tr');

    const actionCell = document.createElement('td');
    const del = el('button', 'btn reject sm', 'حذف');
    del.type = 'button';
    del.addEventListener('click', async () => {
      if (!window.confirm(`هيتم حذف الكود ${item.id} نهائيًا. متأكد؟`)) return;
      try {
        setError('codeDeleteError', '');
        await api(`/api/codes?id=${encodeURIComponent(item.id)}`, { method: 'DELETE' });
        await loadAll();
      } catch (error) {
        setError('codeDeleteError', error.message);
      }
    });
    actionCell.appendChild(del);

    row.append(
      textCell(item.id),
      textCell(trackLabel(item.track)),
      badgeCell(item.status),
      textCell(item.redeemedAt ? formatDate(item.redeemedAt) : formatDate(item.expiresAt)),
      textCell(item.redeemedBy || '—'),
      actionCell,
    );
    body.appendChild(row);
  }
}

function renderAudit(items, targetId) {
  const list = $(targetId);
  if (!items?.length) {
    list.innerHTML = '<div class="empty">لا توجد أحداث بعد.</div>';
    return;
  }
  list.innerHTML = '';
  for (const item of items) {
    const row = el('div', 'audit-item');
    row.append(
      el('span', '', formatDate(item.at)),
      el('strong', '', auditLabels[item.action] || item.action),
      el('span', '', item.studentId || item.requestId || item.ip || ''),
      el('span', '', item.note || ''),
    );
    list.appendChild(row);
  }
}

function renderOverview(data) {
  if (!data?.totals) return;
  const totals = data.totals;
  setText('statStudents', totals.students);
  setText('statApproved', totals.approved);
  setText('statPending', totals.pending);
  setText('statRunning', totals.running);

  const breakdown = $('trackBreakdown');
  breakdown.innerHTML = '';
  const tracksData = data.tracks || [];
  if (!tracksData.length) {
    breakdown.appendChild(el('div', 'empty', 'لا توجد بيانات بعد.'));
  } else {
    for (const track of tracksData) {
      const row = el('div', 'track-row');
      const name = el('div', 'track-name');
      name.append(
        el('strong', '', track.label),
        el('small', '', `${track.courseLabel} · ${track.enabled ? 'متاح' : 'تحت التجربة'}`),
      );
      const bar = el('div', 'track-bar');
      const fill = document.createElement('i');
      const pct = track.students ? Math.round((track.approved / track.students) * 100) : 0;
      fill.style.width = `${pct}%`;
      bar.appendChild(fill);
      row.append(name, bar, el('span', 'track-count', `${track.approved}/${track.students} مفعّل`));
      breakdown.appendChild(row);
    }
  }

  const recent = $('recentPayments');
  recent.innerHTML = '';
  const items = data.recentRequests || [];
  if (!items.length) {
    recent.appendChild(el('div', 'empty', 'لا توجد دفعات بعد.'));
  } else {
    for (const item of items) {
      const row = el('div', 'recent-row');
      const copy = el('div');
      copy.append(
        el('strong', '', `${item.name || '—'} · ${item.studentId || '—'}`),
        el('span', 'recent-meta', `${trackLabel(item.track)} · ${item.paymentMethod === 'direct' ? 'مباشر' : 'انستا باي'} · ${formatDate(item.createdAt)}`),
      );
      row.append(copy, makeBadge(item.status));
      recent.appendChild(row);
    }
  }

  renderAudit(data.recentAudit || [], 'overviewAudit');
}

function renderStudents(items) {
  cache.students = items || [];
  const query = String($('studentSearch').value || '').trim().toLowerCase();
  const filtered = cache.students.filter((student) => {
    const haystack = [student.studentId, student.name, student.trackLabel, student.paymentStatus].join(' ').toLowerCase();
    return haystack.includes(query);
  });
  setText('studentsCount', `${filtered.length} طالب`);

  const body = $('studentsBody');
  if (!filtered.length) {
    body.innerHTML = '<tr><td colspan="7" class="empty">لا توجد طلاب بعد.</td></tr>';
    return;
  }
  body.innerHTML = '';
  for (const student of filtered) {
    const row = document.createElement('tr');
    row.append(
      textCell(student.studentId),
      textCell(student.name),
      textCell(student.trackLabel),
      badgeCell(student.paymentStatus),
      textCell(student.progress ? `${student.progress.completed || 0}/${student.progress.total || 42}` : '—'),
      badgeCell(student.jobStatus || (student.needsRelogin ? 'error' : null)),
      textCell(formatDate(student.createdAt)),
    );
    body.appendChild(row);
  }
}

/* --------------------------- ALERTS + LOAD --------------------------- */

function announcePayment(count) {
  const toast = $('newPaymentToast');
  toast.hidden = false;
  for (const id of ['pendingStatCard']) {
    const card = $(id);
    if (card) {
      card.classList.remove('pulse');
      void card.offsetWidth;
      card.classList.add('pulse');
    }
  }
  const navBadge = $('navPending');
  if (!navBadge.hidden) {
    navBadge.classList.remove('pulse');
    void navBadge.offsetWidth;
    navBadge.classList.add('pulse');
  }
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { toast.hidden = true; }, 12000);

  if (localStorage.getItem('noor_notify') === '1' && 'Notification' in window && Notification.permission === 'granted') {
    try {
      new Notification('عملية دفع جديدة', {
        body: `${count} عملية بانتظار المراجعة`,
        tag: 'noor-payment',
      });
    } catch { /* notifications can be blocked */ }
  }
}

async function loadAll() {
  if (!sessionReady) return;
  const [requests, codes, audit, students, overview] = await Promise.all([
    api('/api/requests'),
    api('/api/codes'),
    api('/api/audit'),
    api('/api/students'),
    api('/api/overview'),
  ]);

  const items = requests.items || [];
  const pendingIds = items.filter((item) => item.status === 'pending').map((item) => item.id);
  if (knownPendingIds !== null) {
    const fresh = pendingIds.filter((id) => !knownPendingIds.includes(id));
    if (fresh.length) announcePayment(fresh.length);
  }
  knownPendingIds = pendingIds;

  renderRequests(items);
  renderCodes(codes.items || []);
  cache.audit = audit.items || [];
  renderAudit(cache.audit, 'auditList');
  renderStudents(students.items || []);
  renderOverview(overview);
  $('lastUpdated').textContent = `تحديث ${new Date().toLocaleTimeString('ar-EG', { hour12: false })}`;
}

async function refresh() {
  try {
    await loadAll();
  } catch (error) {
    if (/سجّل|صلاحية|401|403/.test(error.message)) showLogin('انتهت الجلسة. سجّل الدخول مرة تانية.');
    else setError('decisionError', error.message);
  }
}

/* --------------------------- ACTIONS --------------------------- */

async function decide(id, decision, note) {
  setError('decisionError', '');
  try {
    const result = await api('/api/decide', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id, decision, note }),
    });
    $('adminHint').textContent = result.message || 'تم حفظ القرار.';
    await loadAll();
  } catch (error) {
    setError('decisionError', error.message);
  }
}

async function copyValue(value, button, label) {
  if (!value) return;
  try {
    await navigator.clipboard.writeText(value);
  } catch {
    const temp = document.createElement('textarea');
    temp.value = value;
    document.body.appendChild(temp);
    temp.select();
    try { document.execCommand('copy'); } catch { /* ignore */ }
    temp.remove();
  }
  button.textContent = 'تم النسخ ✅';
  setTimeout(() => { button.textContent = label; }, 2000);
}

$('notifyButton').addEventListener('click', async () => {
  if (!('Notification' in window)) {
    $('notifyButton').textContent = '🔕 المتصفح مش بيدعم التنبيهات';
    return;
  }
  try {
    const permission = await Notification.requestPermission();
    const enabled = permission === 'granted';
    localStorage.setItem('noor_notify', enabled ? '1' : '0');
    $('notifyButton').textContent = enabled ? '🔔 تنبيهات شغالة' : '🔕 تنبيهات مقفولة';
  } catch {
    $('notifyButton').textContent = '🔕 تنبيهات مقفولة';
  }
});

$('toastGo').addEventListener('click', () => {
  $('newPaymentToast').hidden = true;
  navigate('payments');
  $('requestsBody').scrollIntoView({ behavior: 'smooth', block: 'center' });
});

$('refreshButton').addEventListener('click', () => { void refresh(); });

$('studentSearch').addEventListener('input', () => renderStudents(cache.students));

$('codeForm').addEventListener('submit', async (event) => {
  event.preventDefault();
  setError('codeError', '');
  $('codeResult').hidden = true;
  const button = $('codeButton');
  button.disabled = true;
  button.textContent = 'جاري التوليد…';
  try {
    const result = await api('/api/codes', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        track: $('codeTrack').value,
        count: Number($('codeCount').value) || 1,
        days: Number($('codeDays').value) || 30,
        note: $('codeNote').value.trim(),
      }),
    });
    $('codeOutput').value = (result.codes || []).join('\n');
    $('codeResult').hidden = false;
    await loadAll();
  } catch (error) {
    setError('codeError', error.message);
  } finally {
    button.disabled = false;
    button.textContent = 'توليد أكواد';
  }
});

$('copyCodes').addEventListener('click', () => {
  void copyValue($('codeOutput').value, $('copyCodes'), 'نسخ الأكواد');
});

$('directForm').addEventListener('submit', async (event) => {
  event.preventDefault();
  setError('directError', '');
  $('directResult').hidden = true;
  const button = $('directButton');
  button.disabled = true;
  button.textContent = 'جاري الدخول والحل…';
  try {
    const result = await api('/api/direct-solve', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        track: $('directTrack').value,
        studentId: $('directStudentId').value.trim(),
        password: $('directPassword').value,
        note: $('directNote').value.trim(),
        issueCode: $('directIssueCode').checked,
      }),
    });
    $('directPassword').value = '';
    const pieces = [result.message];
    if (result.jobId) pieces.push(`رقم الحل: ${result.jobId}`);
    if (result.error) pieces.push(result.error);
    $('directMessage').textContent = pieces.join(' — ');
    $('directCode').textContent = result.code || '';
    $('directCode').parentElement.hidden = !result.code;
    $('directResult').hidden = false;
    await loadAll();
  } catch (error) {
    setError('directError', error.message);
  } finally {
    button.disabled = false;
    button.textContent = 'ادخل وابدأ الحل';
  }
});

$('copyDirectCode').addEventListener('click', () => {
  void copyValue($('directCode').textContent, $('copyDirectCode'), 'نسخ الكود');
});

$('loginForm').addEventListener('submit', async (event) => {
  event.preventDefault();
  setError('loginError', '');
  const button = $('loginForm').querySelector('button');
  button.disabled = true;
  button.textContent = 'جاري الدخول…';
  try {
    await api('/api/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ password: $('adminPassword').value }),
    });
    $('adminPassword').value = '';
    showPanel();
    navigate(currentView(), false);
    await loadAll();
    if (!refreshTimer) {
      refreshTimer = setInterval(() => { void refresh(); }, 6000);
    }
  } catch (error) {
    setError('loginError', error.message);
  } finally {
    button.disabled = false;
    button.textContent = 'دخول اللوحة';
  }
});

$('adminLogout').addEventListener('click', async () => {
  try { await api('/api/logout', { method: 'POST' }); } catch { /* ignore */ }
  showLogin('');
  navigate('overview');
});

(async () => {
  await loadTracks();
  $('notifyButton').textContent = localStorage.getItem('noor_notify') === '1'
    ? '🔔 تنبيهات شغالة' : '🔔 التنبيهات';
  navigate(currentView(), false);
  try {
    const session = await api('/api/session');
    if (session.authenticated) {
      showPanel();
      navigate(currentView(), false);
      await loadAll();
      refreshTimer = setInterval(() => { void refresh(); }, 6000);
    } else {
      showLogin('');
    }
  } catch {
    showLogin('');
  }
})();
