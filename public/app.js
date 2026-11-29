'use strict';

const $ = (id) => document.getElementById(id);

const SECTIONS = ['introCard', 'pendingCard', 'dashboard'];

const state = {
  track: 'grade1_js',
  tracks: [],
  pollTimer: null,
  pollDelay: 0,
  lastLogCount: 0,
  lastPaymentStatus: null,
};

async function api(path, options = {}) {
  const response = await fetch(path, {
    credentials: 'same-origin',
    ...options,
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || `طلب فاشل (${response.status})`);
  return data;
}

function showSection(id) {
  for (const section of SECTIONS) $(section).hidden = section !== id;
  if (id !== 'dashboard') stopPolling();
  if (id !== 'requestCard') closeRequestModal();
}

function openRequestModal() {
  $('requestModal').hidden = false;
  document.body.classList.add('modal-open');
  $('closeRequestModal').focus();
}

function closeRequestModal() {
  if ($('requestModal').hidden) return;
  $('requestModal').hidden = true;
  document.body.classList.remove('modal-open');
  setError('requestError', '');
}

function setError(id, message) {
  const box = $(id);
  box.textContent = message || '';
  box.hidden = !message;
}

function setButton(button, disabled, text) {
  button.disabled = disabled;
  if (text) button.textContent = text;
}

function setStatus(text, className = '') {
  const el = $('jobStatus');
  el.textContent = text;
  el.className = `status ${className}`.trim();
}

function renderProgress(progress) {
  if (!progress) return;
  const total = Number(progress.total || 42);
  const completed = Number(progress.completed || 0);
  const diamonds = Number(progress.diamonds || 0);
  const maxDiamonds = Number(progress.maxDiamonds || total * 5);

  $('chapterLabel').textContent = `${completed} / ${total}`;
  $('diamondLabel').textContent = `${diamonds} / ${maxDiamonds}`;
  $('chapterBar').style.width = `${total ? (completed / total) * 100 : 0}%`;
  $('diamondBar').style.width = `${maxDiamonds ? (diamonds / maxDiamonds) * 100 : 0}%`;

  const chapters = progress.chapters || [];
  const next = chapters.find((chapter) => !chapter.completed);
  const lastDone = [...chapters].reverse().find((chapter) => chapter.completed);
  $('currentChapter').textContent = next
    ? `الفصل ${next.seq}`
    : lastDone ? `الفصل ${lastDone.seq}` : '—';
  $('remainingChapters').textContent = String(Math.max(0, total - completed));

  const finished = completed >= total && diamonds >= maxDiamonds;
  $('solveButton').textContent = finished ? 'إعادة التأكد من الإجابات' : 'ابدأ الحل / أكمل';
}

function renderLogs(logs) {
  const box = $('logBox');
  const count = logs?.length || 0;
  if (!count) {
    if (state.lastLogCount !== 0) {
      box.innerHTML = '<div class="log-empty">هنا هتشوف حالة كل فصل أول بأول.</div>';
      state.lastLogCount = 0;
    }
    return;
  }
  if (count === state.lastLogCount) return;

  box.innerHTML = '';
  for (const entry of logs) {
    const line = document.createElement('div');
    line.className = 'log-line';
    const time = document.createElement('span');
    time.className = 'log-time';
    time.textContent = new Date(entry.at).toLocaleTimeString('ar-EG', { hour12: false });
    const message = document.createElement('span');
    message.textContent = entry.message;
    line.append(time, message);
    box.appendChild(line);
  }
  state.lastLogCount = count;
  box.scrollTop = box.scrollHeight;
}

function renderJob(job) {
  if (!job) {
    setStatus('جاهز');
    $('solveState').textContent = 'جاهز';
    setButton($('solveButton'), false);
    return;
  }
  renderLogs(job.logs);
  if (job.status === 'queued' || job.status === 'running') {
    setStatus('جاري الحل…', 'running');
    $('solveState').textContent = 'جاري الحل';
    setButton($('solveButton'), true, 'جاري الحل…');
  } else if (job.status === 'done') {
    setStatus('تم ✅', 'done');
    $('solveState').textContent = 'خلص';
    setButton($('solveButton'), false);
  } else if (job.status === 'error') {
    setStatus('خطأ', 'error');
    $('solveState').textContent = 'محتاج إعادة المحاولة';
    setButton($('solveButton'), false, 'إعادة المحاولة');
  }
}

function renderMe(data) {
  const student = data.student || {};
  $('logoutButton').hidden = false;
  $('studentLine').textContent = `${student.name || student.id || '—'} · ${student.id || ''} · ${student.trackLabel || student.track || '—'}`;
  renderProgress(data.progress);

  const status = student.paymentStatus;
  if (status === 'pending') {
    $('pendingHint').textContent = data.payment?.reference
      ? `رقم العملية: ${data.payment.reference} — هتفتح الصفحة لوحدها بعد الموافقة.`
      : 'سيب الصفحة مفتوحة أو ارجع لها بعد شوية.';
    showSection('pendingCard');
    startPolling(3000);
    return;
  }
  if (status === 'rejected') {
    showSection('introCard');
    openRequestModal();
    setError('requestError', data.payment?.note || 'تم رفض الدفع. راجع الصورة وأعد الإرسال.');
    $('studentId').value = student.id || '';
    return;
  }

  showSection('dashboard');
  $('reloginBox').hidden = !student.needsRelogin;
  $('reloginId').value = student.id || '';
  setError('reloginError', '');
  setError('solveError', student.lastError || '');
  renderJob(data.job);
  startPolling(data.job?.status === 'queued' || data.job?.status === 'running' ? 1200 : 4000);
}

function stopPolling() {
  if (state.pollTimer) clearInterval(state.pollTimer);
  state.pollTimer = null;
}

function startPolling(delay) {
  if (state.pollTimer && state.pollDelay === delay) return;
  stopPolling();
  state.pollDelay = delay;
  state.pollTimer = setInterval(refreshMe, delay);
}

function showGuest() {
  stopPolling();
  showSection('introCard');
  $('logoutButton').hidden = true;
}

async function refreshMe() {
  try {
    const data = await api('/api/me');
    if (!data.authenticated) {
      showGuest();
      return;
    }
    renderMe(data);
  } catch (error) {
    if (/سجّل الدخول/.test(error.message)) showGuest();
  }
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function selectTrack(id) {
  state.track = id;
  const track = state.tracks.find((item) => item.id === id);
  if (track) {
    const price = Number(track.price);
    const originalPrice = Number(track.originalPrice ?? price);
    const oldPrice = $('oldPriceLabel');
    const saveLabel = $('saveLabel');
    if (track.free) {
      $('priceLabel').textContent = 'المسار ده مجاني';
      oldPrice.hidden = true;
      saveLabel.hidden = true;
    } else if (track.offer && originalPrice > price) {
      $('priceLabel').textContent = `المبلغ بعد الخصم: ${price} جنيه مصري`;
      oldPrice.textContent = `قبل الخصم: ${originalPrice} جنيه`;
      oldPrice.hidden = false;
      saveLabel.textContent = `وفّرت ${originalPrice - price} جنيه — خصم ${track.discountPercent || 50}%`;
      saveLabel.hidden = false;
    } else {
      $('priceLabel').textContent = `المبلغ: ${price} جنيه مصري`;
      oldPrice.hidden = true;
      saveLabel.hidden = true;
    }
    $('selectedTrackLabel').textContent = `${track.label} — ${track.courseLabel}`;
  }
  for (const card of document.querySelectorAll('.track')) {
    card.classList.toggle('selected', card.dataset.track === id);
  }
}

function renderTracks(tracks, offer) {
  const grid = $('trackGrid');
  grid.innerHTML = '';
  if (!tracks?.length) {
    tracks = [{
      id: 'grade1_js', label: 'الصف الأول الثانوي', courseLabel: 'JavaScript',
      price: 60, originalPrice: 120, discountPercent: 50, offer: true,
      chapters: 42, enabled: true, free: false,
    }];
  }
  state.tracks = tracks;
  const offerPercent = Number(offer?.percent) || tracks.find((item) => item.offer)?.discountPercent || 50;
  if (offer?.active !== false && offerPercent > 0) {
    $('offerBanner').textContent = `عرض خاص: خصم ${offerPercent}% على كل المسارات — السعر بعد الخصم ظاهر جنب كل مسار`;
    $('promoChip').textContent = `🔥 خصم ${offerPercent}% شغّال دلوقتي`;
    $('offerBanner').hidden = false;
    $('promoChip').hidden = false;
  } else {
    $('offerBanner').hidden = true;
    $('promoChip').hidden = true;
  }

  for (const track of tracks) {
    const card = el('button', `track${track.enabled ? '' : ' locked'}`);
    card.type = 'button';
    card.dataset.track = track.id;
    card.disabled = !track.enabled;

    const top = el('div', 'track-top');
    const icon = el('span', 'track-icon', track.free ? '◇' : track.id.includes('royal') ? '✦' : '⌘');
    const titleWrap = el('div', 'track-title');
    titleWrap.append(
      el('strong', '', track.label),
      el('small', '', `${track.courseLabel} — ${track.chapters ? `${track.chapters} مرحلة` : 'خدمات'}`),
    );
    top.append(icon, titleWrap);

    const bottom = el('div', 'track-bottom');
    const originalPrice = Number(track.originalPrice ?? track.price);
    const price = Number(track.price);
    const priceText = track.free
      ? 'مجاني'
      : track.offer && originalPrice > price
        ? `كان ${originalPrice} ← ${price} جنيه`
        : `${price} جنيه`;
    bottom.append(
      el('span', 'track-price', priceText),
      el('span', 'track-meta', track.enabled ? 'دفع مرة واحدة' : 'قيد التجربة'),
      el('span', `track-tag${track.enabled ? '' : ' muted'}`, track.enabled ? (track.free ? 'مجاني' : 'متاح دلوقتي') : 'قريبًا'),
      el('span', 'track-arrow', track.enabled ? '←' : '•'),
    );

    card.append(top, bottom);
    card.addEventListener('click', () => {
      selectTrack(track.id);
      setError('requestError', '');
      openRequestModal();
    });
    grid.appendChild(card);
  }

  selectTrack(tracks.find((item) => item.enabled)?.id || tracks[0].id);
}

async function loadTracks() {
  try {
    const data = await api('/api/config');
    renderTracks(data.tracks || [], data.offer);
  } catch {
    renderTracks([]);
  }
}

$('continueButton').addEventListener('click', () => {
  $('trackGrid').scrollIntoView({ behavior: 'smooth', block: 'start' });
});

$('backToGrades').addEventListener('click', closeRequestModal);

$('closeRequestModal').addEventListener('click', closeRequestModal);

$('requestModal').addEventListener('click', (event) => {
  if (event.target === $('requestModal')) closeRequestModal();
});

document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && !$('requestModal').hidden) closeRequestModal();
});

$('screenshot').addEventListener('change', () => {
  const file = $('screenshot').files?.[0];
  $('uploadLabel').textContent = file ? file.name : 'اضغط هنا وارفع صورة العملية';
});

$('requestForm').addEventListener('submit', async (event) => {
  event.preventDefault();
  setError('requestError', '');
  const button = $('requestButton');
  setButton(button, true, 'جاري الإرسال…');

  const formData = new FormData();
  formData.append('track', state.track);
  formData.append('studentId', $('studentId').value.trim());
  formData.append('password', $('password').value);
  formData.append('reference', $('reference').value.trim());
  formData.append('sender', $('sender').value.trim());
  formData.append('screenshot', $('screenshot').files[0]);

  try {
    await api('/api/request', { method: 'POST', body: formData });
    $('password').value = '';
    showSection('pendingCard');
    startPolling(3000);
  } catch (error) {
    setError('requestError', error.message);
  } finally {
    setButton(button, false, 'إرسال للمراجعة');
  }
});

$('pendingRefresh').addEventListener('click', () => { void refreshMe(); });

$('refreshButton').addEventListener('click', () => { void refreshMe(); });

$('solveButton').addEventListener('click', async () => {
  const button = $('solveButton');
  setButton(button, true, 'جاري التحضير…');
  setError('solveError', '');
  try {
    await api('/api/retry', { method: 'POST' });
    setStatus('جاري الحل…', 'running');
    await refreshMe();
  } catch (error) {
    setError('solveError', error.message);
    setButton(button, false, 'إعادة المحاولة');
  }
});

$('reloginForm').addEventListener('submit', async (event) => {
  event.preventDefault();
  setError('reloginError', '');
  const button = $('reloginForm').querySelector('button');
  setButton(button, true, 'جاري التحديث…');
  try {
    await api('/api/relogin', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        studentId: $('reloginId').value.trim(),
        password: $('reloginPassword').value,
      }),
    });
    $('reloginPassword').value = '';
    $('reloginBox').hidden = true;
    await api('/api/retry', { method: 'POST' });
    await refreshMe();
  } catch (error) {
    setError('reloginError', error.message);
  } finally {
    setButton(button, false, 'تحديث الدخول');
  }
});

$('claimForm').addEventListener('submit', async (event) => {
  event.preventDefault();
  setError('claimError', '');
  const button = $('claimForm').querySelector('button');
  setButton(button, true, 'جاري الدخول…');
  try {
    await api('/api/claim', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        studentId: $('claimStudentId').value.trim(),
        password: $('claimPassword').value,
      }),
    });
    $('claimPassword').value = '';
    await refreshMe();
  } catch (error) {
    setError('claimError', error.message);
  } finally {
    setButton(button, false, 'عرض التقدم');
  }
});

$('redeemForm').addEventListener('submit', async (event) => {
  event.preventDefault();
  setError('redeemError', '');
  const button = $('redeemForm').querySelector('button');
  setButton(button, true, 'جاري التفعيل…');
  try {
    const result = await api('/api/redeem', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        code: $('redeemCode').value.trim(),
        studentId: $('redeemStudentId').value.trim(),
        password: $('redeemPassword').value,
      }),
    });
    $('redeemPassword').value = '';
    $('redeemCode').value = '';
    await refreshMe();
    if (result.error) setError('redeemError', result.error);
  } catch (error) {
    setError('redeemError', error.message);
  } finally {
    setButton(button, false, 'تفعيل');
  }
});

$('logoutButton').addEventListener('click', async () => {
  try { await api('/api/logout', { method: 'POST' }); } catch { /* ignore */ }
  stopPolling();
  state.lastLogCount = 0;
  state.lastPaymentStatus = null;
  $('logoutButton').hidden = true;
  $('studentId').value = '';
  $('password').value = '';
  $('reference').value = '';
  $('sender').value = '';
  $('screenshot').value = '';
  $('claimStudentId').value = '';
  $('claimPassword').value = '';
  $('redeemCode').value = '';
  $('redeemStudentId').value = '';
  $('redeemPassword').value = '';
  setError('claimError', '');
  setError('redeemError', '');
  $('uploadLabel').textContent = 'اضغط هنا وارفع صورة العملية';
  showSection('introCard');
});

(async () => {
  await loadTracks();
  try {
    const data = await api('/api/me');
    if (data.authenticated) renderMe(data);
    else showGuest();
  } catch {
    showGuest();
  }
})();
