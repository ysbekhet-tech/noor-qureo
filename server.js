'use strict';

const http = require('node:http');
const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');

const {
  DATA_DIR,
  decryptFromFile,
  encryptToFile,
  hashPassword,
  randomToken,
  safeEqualString,
  secureDelete,
  tokenHash,
  verifyPassword,
} = require('./lib/crypto');
const { EncryptedStore } = require('./lib/store');
const { readMultipart, field, uploadedImage } = require('./lib/multipart');
const {
  SECURITY_HEADERS,
  clientIp,
  cookieString,
  cookiesEnabled,
  ipAllowed,
  originAllowed,
  rateLimit,
} = require('./lib/security');

const PORT = Number(process.env.PORT || 3000);
const BASE = 'https://me-tp.qureo.education';
const MAX_DIAMOND_PER_CHAPTER = 5;
const DEFAULT_TRACK = 'grade1_js';
const BUILD_VERSION = '1.0.2';

// Limited-time promotion: half price on every paid track. The original price
// is kept alongside the charged price so the UI can show the saving clearly.
const DISCOUNT_PERCENT = 50;

// Public service catalogue inspired by the publicly visible QUREO solver market.
// All tracks accept submissions so students can log in while each course is
// linked to its real QUREO section after testing with an authorised account.
const TRACKS = {
  grade1_js: {
    id: 'grade1_js',
    label: 'الصف الأول الثانوي',
    courseLabel: 'JavaScript',
    sectionId: 5,
    courseId: 'javascript_ar',
    originalPrice: 120,
    price: 60,
    chapters: 42,
    enabled: true,
  },
  grade2_py: {
    id: 'grade2_py',
    label: 'الصف الثاني الثانوي',
    courseLabel: 'Python',
    sectionId: null,
    courseId: 'python_ar',
    originalPrice: 150,
    price: 75,
    chapters: 25,
    enabled: true,
  },
  grade2_js: {
    id: 'grade2_js',
    label: 'الصف الثاني الثانوي',
    courseLabel: 'JavaScript',
    sectionId: null,
    courseId: 'javascript_ar',
    originalPrice: 150,
    price: 75,
    chapters: 54,
    enabled: true,
  },
  full_qureo: {
    id: 'full_qureo',
    label: 'كيريو كاملة',
    courseLabel: 'Python + JavaScript',
    sectionId: null,
    courseId: null,
    originalPrice: 250,
    price: 125,
    chapters: 79,
    enabled: true,
  },
  royal: {
    id: 'royal',
    label: 'الحل الملكي الشامل',
    courseLabel: 'كيريو + الثقافة المالية + سفنكس',
    sectionId: null,
    courseId: null,
    originalPrice: 350,
    price: 175,
    chapters: 101,
    enabled: true,
  },
  sprix: {
    id: 'sprix',
    label: 'الثقافة المالية',
    courseLabel: 'SPRIX',
    sectionId: null,
    courseId: null,
    originalPrice: 100,
    price: 50,
    chapters: 22,
    enabled: true,
  },
  sphinx: {
    id: 'sphinx',
    label: 'لعبة سفنكس',
    courseLabel: 'البورصة والأسهم',
    sectionId: null,
    courseId: null,
    originalPrice: 0,
    price: 0,
    chapters: 30,
    enabled: true,
  },
  checker: {
    id: 'checker',
    label: 'فحص نسبة الإنجاز',
    courseLabel: 'تقرير شامل',
    sectionId: null,
    courseId: null,
    originalPrice: 0,
    price: 0,
    chapters: 0,
    enabled: true,
  },
};

function getTrack(id) {
  return TRACKS[String(id || '')] || null;
}

function publicTrack(track) {
  const originalPrice = track.originalPrice ?? track.price;
  return {
    id: track.id,
    label: track.label,
    courseLabel: track.courseLabel,
    price: track.price,
    originalPrice,
    discountPercent: originalPrice > track.price ? DISCOUNT_PERCENT : 0,
    offer: originalPrice > track.price,
    chapters: track.chapters,
    enabled: track.enabled,
    free: track.price === 0,
  };
}

// Activation codes are shown to the admin once, then only their SHA-256 hash
// is kept inside the encrypted store. Ambiguous letters are omitted.
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

function formatCode() {
  const chars = [];
  for (const byte of crypto.randomBytes(12)) {
    chars.push(CODE_ALPHABET[byte % CODE_ALPHABET.length]);
  }
  const groups = [];
  for (let index = 0; index < chars.length; index += 4) {
    groups.push(chars.slice(index, index + 4).join(''));
  }
  return `NOOR-${groups.join('-')}`;
}

function normaliseCode(value) {
  return String(value || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
}

const CREDENTIAL_TTL = 7 * 24 * 60 * 60 * 1000;
const STUDENT_COOKIE = 'qstudent';
const ADMIN_COOKIE = 'qadmin';

const publicDir = path.join(__dirname, 'public');
const store = new EncryptedStore();
const liveClients = new Map();
const adminSessions = new Map();

let adminConfig = null;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function isProduction() {
  return String(process.env.NODE_ENV || '').toLowerCase() === 'production';
}

function blobPath(requestId) {
  return path.join(DATA_DIR, 'blobs', `${requestId}.enc`);
}

/* ------------------------------ QUREO CLIENT ------------------------------ */

class QureoClient {
  constructor(cookies = {}) {
    this.cookies = new Map(Object.entries(cookies || {}));
  }

  addSetCookies(headers) {
    let values = [];
    if (typeof headers.getSetCookie === 'function') {
      values = headers.getSetCookie();
    } else {
      const raw = headers.get('set-cookie');
      if (raw) values = [raw];
    }
    for (const value of values) {
      const pair = String(value).split(';')[0];
      const idx = pair.indexOf('=');
      if (idx < 0) continue;
      const name = pair.slice(0, idx).trim();
      const val = pair.slice(idx + 1).trim();
      if (name) this.cookies.set(name, val);
    }
  }

  cookieHeader() {
    return [...this.cookies.entries()].map(([k, v]) => `${k}=${v}`).join('; ');
  }

  cookieObject() {
    return Object.fromEntries(this.cookies.entries());
  }

  async request(method, urlPath, body, options = {}) {
    const headers = {
      accept: 'application/json',
      origin: BASE,
      referer: `${BASE}/`,
      'user-agent': 'Mozilla/5.0 (compatible; QureoPlatform/1.0)',
      ...(options.headers || {}),
    };
    const cookie = this.cookieHeader();
    if (cookie) headers.cookie = cookie;
    if (body !== undefined) headers['content-type'] = 'application/json';

    const response = await fetch(`${BASE}${urlPath}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      redirect: 'manual',
    });
    this.addSetCookies(response.headers);

    if (response.status === 401 || response.status === 403) {
      const error = new Error('انتهت جلسة الدخول أو الصلاحية. سجّل الدخول مرة تانية.');
      error.status = response.status;
      throw error;
    }
    if (response.status >= 400) {
      let detail = '';
      try { detail = await response.text(); } catch { /* ignore */ }
      throw new Error(`فشل الطلب (${response.status}): ${detail.slice(0, 300)}`);
    }

    const text = await response.text();
    if (!text) return null;
    try { return JSON.parse(text); } catch { return text; }
  }
}

function credentialError() {
  const error = new Error('كود التلميذ أو الباسورد غلط. تأكد منهم وحاول تاني.');
  error.status = 401;
  error.code = 'INVALID_CREDENTIALS';
  return error;
}

async function qureoLogin(studentId, password) {
  const client = new QureoClient();
  const response = await fetch(`${BASE}/oauth2/password-login`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json',
      origin: BASE,
      referer: `${BASE}/`,
      'user-agent': 'Mozilla/5.0 (compatible; QureoPlatform/1.0)',
    },
    body: JSON.stringify({ student_id: String(studentId).trim(), password }),
    redirect: 'manual',
  });
  client.addSetCookies(response.headers);

  if (!(response.ok || [301, 302, 303].includes(response.status))) {
    if (response.status === 401) throw credentialError();
    let detail = '';
    try { detail = await response.text(); } catch { /* ignore */ }
    if (detail.includes('password_mismatch')) throw credentialError();
    if (response.status === 403 || /<html|blocked|access denied/i.test(detail.slice(0, 1000))) {
      const error = new Error('QUREO بيمنع الدخول من سيرفر الاستضافة الحالي. جرّب الرابط البديل أو استخدم استضافة بعنوان مش ممنوع.');
      error.status = 502;
      error.code = 'QUREO_BLOCKED';
      throw error;
    }
    throw new Error(`تعذّر الدخول (${response.status}) ${detail.slice(0, 200)}`);
  }

  const location = response.headers.get('location');
  if (location) {
    const target = new URL(location, BASE).toString();
    const followed = await fetch(target, {
      method: 'GET',
      headers: { cookie: client.cookieHeader(), 'user-agent': 'Mozilla/5.0 (compatible; QureoPlatform/1.0)' },
      redirect: 'manual',
    });
    client.addSetCookies(followed.headers);
  }

  const user = await client.request('GET', '/oauth2/userinfo');
  const me = await client.request('GET', '/api/study/students/me');
  return { client, user, me };
}

function normaliseProgress(raw, courseId = 'javascript_ar') {
  const chapters = (raw || []).map((chapter, index) => ({
    chapterId: chapter.chapter_id,
    seq: index + 1,
    completed: Boolean(chapter.completed_at),
    completedAt: chapter.completed_at || null,
    diamond: Number(chapter.diamond || 0),
    bestCorrectCount: Number(chapter.best_correct_count || 0),
  }));
  const completed = chapters.filter((c) => c.completed).length;
  const diamonds = chapters.reduce((sum, c) => sum + c.diamond, 0);
  return {
    course: courseId,
    total: chapters.length,
    completed,
    diamonds,
    maxDiamonds: chapters.length * MAX_DIAMOND_PER_CHAPTER,
    chapters,
  };
}

async function getProgress(client, track = TRACKS[DEFAULT_TRACK]) {
  if (!track?.sectionId) {
    const error = new Error('المسار ده متاح للدخول، بس محتاجين نربطه بالقسم الصحيح في QUREO قبل بدء الحل.');
    error.code = 'TRACK_NOT_LINKED';
    throw error;
  }
  const raw = await client.request('GET', `/api/study/students/sections/${track.sectionId}/chapters`);
  return normaliseProgress(raw, track.courseId);
}

// Submission must still work while a new track is waiting for its section id.
async function safeProgress(client, track) {
  try {
    return await getProgress(client, track);
  } catch (error) {
    if (error?.code === 'TRACK_NOT_LINKED') return null;
    throw error;
  }
}

/* ------------------------------- SOLVER CORE ------------------------------ */

async function persistJob(job) {
  try {
    await store.update((data) => {
      const saved = data.jobs[job.id];
      if (!saved) return;
      saved.status = job.status;
      saved.logs = job.logs;
      saved.progress = job.progress;
      saved.result = job.result;
      saved.error = job.error;
      saved.finishedAt = job.finishedAt;
      if (job.progress) {
        const student = data.students[job.studentHash];
        if (student) student.progress = job.progress;
      }
    });
  } catch (error) {
    console.error('[store] تعذّر حفظ حالة العملية:', error?.message || error);
  }
}

function log(job, message) {
  job.logs.push({ at: new Date().toISOString(), message: String(message) });
  if (job.logs.length > 800) job.logs.splice(0, job.logs.length - 800);
  if (job.logs.length % 10 === 0) void persistJob(job);
}

function answerFromLectureTalk(talk) {
  const code = talk?.body?.codes?.[0];
  if (!code) return { answer: '// answer', lang: 'javascript' };
  if (code.model_answer) return { answer: code.model_answer, lang: code.lang || 'javascript' };
  let generated = String(code.code || '');
  for (const placeholder of code.placeholders || []) {
    const replacement = placeholder.model_answer || placeholder.alternative_code || placeholder.default_code || '';
    generated = generated.split(placeholder.name).join(replacement);
  }
  return { answer: generated || '// answer', lang: code.lang || 'javascript' };
}

async function solveLecture(client, lecture, job, chapterId) {
  let studentLectures = [];
  try {
    studentLectures = await client.request('GET', `/api/study/students/chapters/${chapterId}/lectures`) || [];
  } catch { /* ignore */ }
  const existing = studentLectures.find((item) => item.lecture_id === lecture.id);
  if (existing?.completed_at) {
    log(job, `المحاضرة ${lecture.seq} مكتملة بالفعل، تم التخطي.`);
    return;
  }

  log(job, `جاري فتح المحاضرة ${lecture.seq}: ${lecture.title || ''}`);
  try {
    await client.request('PUT', `/api/study/students/lectures/${lecture.id}`);
  } catch (error) {
    if (!/already_started|مكتمل|completed/i.test(error?.message || '')) throw error;
  }
  const detail = await client.request('GET', `/api/study/lectures/${lecture.id}`);
  const talks = detail?.talks || [];

  for (const talk of talks) {
    const endpoint = `/api/study/students/lecture-talks/${talk.id}`;
    if (talk.type === 'try' || talk.type === 'try_large') {
      const { answer, lang } = answerFromLectureTalk(talk);
      await client.request('PUT', endpoint, { value: { try: { answer, lang } } });
    } else if (talk.type === 'choice_question') {
      await client.request('PUT', endpoint, { value: { choice_question: { value: '1' } } });
    } else if (talk.type === 'choice_survey') {
      await client.request('PUT', endpoint, { value: { choice_survey: { value: '1' } } });
    }
  }
  await client.request('PUT', `/api/study/students/lectures/${lecture.id}/complete`);
}

function harvestFromResult(result) {
  const data = result?.result || result || {};
  const answers = {};
  for (const item of data.choice_results || []) {
    const correct = (item.choices || []).find((choice) => choice.correct === true);
    answers[item.question_id] = {
      type: 'choice',
      id: correct?.choice?.id || correct?.id || item.choice_id,
    };
  }
  for (const item of data.description_results || []) {
    answers[item.question_id] = {
      type: 'description',
      code: item.model_answer || item.answer_code || '// answer',
    };
  }
  return answers;
}

function fallbackAnswer(question) {
  if (question?.question?.type === 'choice') {
    return { type: 'choice', id: Number(question.question.id) * 10 + 1 };
  }
  return { type: 'description', code: '// answer' };
}

async function submitAnswer(client, kind, question, answer) {
  const questionId = question.question.id;
  if (answer.type === 'choice') {
    return client.request('PUT', `/api/study/students/${kind}-questions/${questionId}/answer/choice`, {
      choice_id: answer.id,
    });
  }
  return client.request('PUT', `/api/study/students/${kind}-questions/${questionId}/answer/description`, {
    answer_code: answer.code,
  });
}

async function solveChapter(client, chapter, job) {
  const chapterId = chapter.chapterId;
  const detail = await client.request('GET', `/api/study/chapters/${chapterId}`);
  const type = detail?.chapter?.test_type === 'review' ? 'review' : 'test';
  const resultPath = `/api/study/students/chapters/${chapterId}/${type}/result`;
  const label = `الفصل ${chapter.seq}`;

  if (!chapter.completed) {
    for (const lecture of detail.lectures || []) {
      await solveLecture(client, lecture, job, chapterId);
    }
  } else {
    log(job, `${label}: المحاضرات مكتملة بالفعل، هنكمّل الاختبار فقط.`);
  }

  log(job, `${label}: المرحلة الأولى — جمع الإجابات الصحيحة (${type}).`);
  await client.request('PUT', `/api/study/students/chapters/${chapterId}/test`);
  let questions = await client.request('GET', `/api/study/chapters/${chapterId}/test`);
  questions = Array.isArray(questions) ? questions : [];

  const harvested = {};
  for (const question of questions) {
    const questionId = question.question.id;
    let answer;
    if (question.question.type === 'choice') {
      const formulaId = Number(questionId) * 10 + 1;
      const chosen = (question.choices || []).some((choice) => choice.id === formulaId)
        ? formulaId
        : question.choices?.[0]?.id || formulaId;
      answer = { type: 'choice', id: chosen };
    } else {
      answer = { type: 'description', code: '// answer' };
    }
    const response = await submitAnswer(client, type, question, answer);
    const result = response?.result || response;
    const model = result?.model_answer || result?.modelAnswer;
    if (model) harvested[questionId] = { type: 'description', code: model };
  }

  try {
    const result = await client.request('GET', resultPath);
    Object.assign(harvested, harvestFromResult(result));
    log(job, `${label}: تم استخراج الإجابات النموذجية من نتيجة الاختبار.`);
  } catch (error) {
    log(job, `${label}: تعذّر قراءة النتيجة المجمّعة، هستخدم الإجابات المحفوظة/الافتراضية.`);
  }

  for (const question of questions) {
    const questionId = question.question.id;
    if (!harvested[questionId]) {
      harvested[questionId] = job.answerCache?.get(`${chapterId}:${questionId}`)
        || fallbackAnswer(question);
    }
  }

  log(job, `${label}: المرحلة الثانية — إعادة الحل بالإجابات الصحيحة.`);
  await client.request('PUT', `/api/study/students/chapters/${chapterId}/test`);
  questions = await client.request('GET', `/api/study/chapters/${chapterId}/test`);
  questions = Array.isArray(questions) ? questions : [];
  for (const question of questions) {
    const answer = harvested[question.question.id] || fallbackAnswer(question);
    await submitAnswer(client, type, question, answer);
  }

  let final = null;
  try {
    final = await client.request('GET', resultPath);
  } catch { /* ignore */ }
  const finalData = final?.result || final || {};
  const correctCount = finalData.correct_count;
  const diamond = finalData.diamond;
  if (correctCount !== undefined) {
    log(job, `${label}: ${correctCount}/${questions.length} إجابة صحيحة${diamond !== undefined ? `، الألماس ${diamond}` : ''}.`);
  } else {
    log(job, `${label}: اكتملت الإجابات.`);
  }

  // Answers are written only into the encrypted store, never to logs or the browser.
  if (job.persistAnswers) await job.persistAnswers(chapterId, harvested);
  await sleep(80);
}

async function clientFromCredentials(record) {
  if (!record || !record.expiresAt || record.expiresAt < Date.now()) {
    throw new Error('انتهت جلسة الدخول. سجّل الدخول مرة تانية عشان يكمل الحل.');
  }
  return new QureoClient(record.cookies || {});
}

async function runSolveJob(job, client) {
  try {
    job.status = 'running';
    await persistJob(job);

    const track = getTrack(job.track) || TRACKS[DEFAULT_TRACK];
    const data = await store.read();
    job.answerCache = new Map();
    for (const [chapterId, answers] of Object.entries(data.answers || {})) {
      for (const [questionId, answer] of Object.entries(answers)) {
        job.answerCache.set(`${chapterId}:${questionId}`, answer);
      }
    }
    job.persistAnswers = async (chapterId, answers) => {
      await store.update((current) => {
        const chapterAnswers = current.answers[chapterId] || (current.answers[chapterId] = {});
        for (const [questionId, answer] of Object.entries(answers)) {
          chapterAnswers[questionId] = answer;
        }
      });
    };

    job.progress = await getProgress(client, track);
    log(job, `بدأ الحل: ${job.progress.completed}/${job.progress.total} فصل مكتمل، ${job.progress.diamonds}/${job.progress.maxDiamonds} ألماس.`);

    for (const chapter of job.progress.chapters) {
      if (chapter.completed && chapter.diamond >= MAX_DIAMOND_PER_CHAPTER) {
        log(job, `الفصل ${chapter.seq}: مكتمل بالفعل بأقصى ألماس، تم التخطي.`);
        continue;
      }
      await solveChapter(client, chapter, job);
      job.progress = await getProgress(client, track);
      await persistJob(job);
    }

    job.progress = await getProgress(client, track);
    job.result = job.progress;
    job.status = 'done';
    log(job, `خلصت! ${job.progress.completed}/${job.progress.total} فصل، ${job.progress.diamonds}/${job.progress.maxDiamonds} ألماس.`);
  } catch (error) {
    job.status = 'error';
    job.error = error?.message || String(error);
    log(job, `خطأ: ${job.error}`);
  } finally {
    job.finishedAt = new Date().toISOString();
    await persistJob(job);
  }
}

/* --------------------------- ADMIN CONFIGURATION -------------------------- */

async function loadAdminConfig() {
  let base = String(process.env.ADMIN_PATH || '').trim();
  let passwordHash = String(process.env.ADMIN_PASSWORD_HASH || '').trim();
  const plaintext = String(process.env.ADMIN_PASSWORD || '');

  if (!base || (!passwordHash && !plaintext)) {
    if (isProduction()) {
      throw new Error('لازم تحدد ADMIN_PATH و ADMIN_PASSWORD_HASH (أو ADMIN_PASSWORD) في متغيرات البيئة.');
    }
    const file = path.join(DATA_DIR, 'dev-admin.json');
    let saved = null;
    try { saved = JSON.parse(await fs.readFile(file, 'utf8')); } catch { /* create */ }
    if (!saved?.base || !saved?.passwordHash) {
      saved = {
        base: `/admin-${randomToken(12)}`,
        password: randomToken(12),
      };
      saved.passwordHash = hashPassword(saved.password);
      await fs.mkdir(DATA_DIR, { recursive: true, mode: 0o700 });
      await fs.writeFile(file, JSON.stringify(saved, null, 2), { mode: 0o600 });
      console.warn(`[dev] رابط الأدمن: http://localhost:${PORT}${saved.base}`);
      console.warn(`[dev] كلمة سر الأدمن: ${saved.password}`);
    }
    base = base || saved.base;
    passwordHash = passwordHash || saved.passwordHash;
  }

  if (!base.startsWith('/')) base = `/${base}`;
  base = base.replace(/\/+$/, '');

  return { base, passwordHash: passwordHash || hashPassword(plaintext) };
}

function adminRoute(pathname) {
  if (!adminConfig) return null;
  if (pathname === adminConfig.base) return '/';
  if (pathname.startsWith(`${adminConfig.base}/`)) return pathname.slice(adminConfig.base.length);
  return null;
}

function getAdmin(request) {
  const token = parseCookies(request.headers.cookie)[ADMIN_COOKIE];
  if (!token) return null;
  const session = adminSessions.get(token);
  if (!session || session.expiresAt < Date.now()) {
    if (token) adminSessions.delete(token);
    return null;
  }
  return session;
}

/* ------------------------------- HTTP HELPERS ----------------------------- */

function parseCookies(header) {
  const result = {};
  for (const part of String(header || '').split(';')) {
    const idx = part.indexOf('=');
    if (idx < 0) continue;
    const key = part.slice(0, idx).trim();
    const value = part.slice(idx + 1).trim();
    if (key) {
      try { result[key] = decodeURIComponent(value); } catch { result[key] = value; }
    }
  }
  return result;
}

function sendRaw(response, status, body, contentType, headers = {}) {
  const payload = Buffer.isBuffer(body) ? body : Buffer.from(String(body), 'utf8');
  const isBinary = /^(image|application\/octet-stream)\//.test(contentType);
  response.writeHead(status, {
    ...SECURITY_HEADERS,
    'content-type': isBinary ? contentType : `${contentType}; charset=utf-8`,
    'content-length': payload.length,
    'cache-control': 'no-store',
    ...headers,
  });
  response.end(payload);
}

function sendJson(response, status, data, headers = {}) {
  sendRaw(response, status, JSON.stringify(data), 'application/json', headers);
}

function sendText(response, status, text, type = 'text/plain', headers = {}) {
  sendRaw(response, status, text, type, headers);
}

async function readJson(request, limit = 256 * 1024) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > limit) throw new Error('الطلب كبير جدًا.');
    chunks.push(chunk);
  }
  const text = Buffer.concat(chunks).toString('utf8');
  if (!text) return {};
  try { return JSON.parse(text); } catch { throw new Error('البيانات المرسلة غير صالحة.'); }
}

function assertOrigin(request) {
  if (!originAllowed(request)) {
    const error = new Error('الطلب غير مسموح من هذا الموقع.');
    error.status = 403;
    throw error;
  }
}

function rejectRate(response, limit) {
  sendJson(response, 429, {
    error: 'محاولات كتير جدًا. حاول تاني بعد شوية.',
    retryAfter: limit.retryAfter,
  }, { 'retry-after': String(limit.retryAfter || 60) });
}

async function servePublicFile(response, file, type) {
  try {
    const content = await fs.readFile(path.join(publicDir, file), 'utf8');
    sendText(response, 200, content, type);
  } catch {
    sendText(response, 500, 'تعذّر تحميل ملفات الواجهة.', 'text/plain');
  }
}

async function serveAdminAsset(response, subroute) {
  if (subroute === '/') {
    try {
      let html = await fs.readFile(path.join(publicDir, 'admin.html'), 'utf8');
      html = html.split('__ADMIN_BASE__').join(adminConfig.base);
      sendText(response, 200, html, 'text/html');
    } catch {
      sendText(response, 500, 'تعذّر تحميل لوحة المراجعة.', 'text/plain');
    }
    return;
  }
  if (subroute === '/assets/styles.css') {
    await servePublicFile(response, 'admin-styles.css', 'text/css');
    return;
  }
  if (subroute === '/assets/app.js') {
    try {
      const source = await fs.readFile(path.join(publicDir, 'admin-app.js'), 'utf8');
      const prefix = `window.__ADMIN_BASE__ = ${JSON.stringify(adminConfig.base)};\n`;
      sendText(response, 200, prefix + source, 'text/javascript');
    } catch {
      sendText(response, 500, 'تعذّر تحميل لوحة المراجعة.', 'text/plain');
    }
    return;
  }
  sendJson(response, 404, { error: 'الصفحة غير موجودة.' });
}

/* ----------------------------- STUDENT HELPERS ---------------------------- */

async function studentState(request) {
  const token = parseCookies(request.headers.cookie)[STUDENT_COOKIE];
  if (!token) return null;
  const presented = tokenHash(token);
  const data = await store.read();
  const hash = data.tokens?.[presented] || presented;
  const student = data.students[hash];
  if (!student) return null;
  return { token, presented, hash, student, data };
}

function studentCookie(response, token) {
  return cookieString(STUDENT_COOKIE, token, {
    sameSite: 'Lax',
    secure: cookiesEnabled(),
    maxAge: 30 * 24 * 60 * 60,
  });
}

function adminCookie(response, token) {
  return cookieString(ADMIN_COOKIE, token, {
    sameSite: 'Strict',
    secure: cookiesEnabled(),
    maxAge: 8 * 60 * 60,
  });
}

function publicStudent(student) {
  const track = getTrack(student.track || student.grade) || TRACKS[DEFAULT_TRACK];
  return {
    id: student.studentId,
    name: student.name || student.studentId,
    track: track.id,
    grade: track.id,
    trackLabel: `${track.label} — ${track.courseLabel}`,
    paymentStatus: student.paymentStatus,
    needsRelogin: Boolean(student.needsRelogin),
    solveCount: Number(student.solveCount || 0),
    lastError: student.lastError || null,
  };
}

function publicJob(job) {
  if (!job) return null;
  return {
    id: job.id,
    status: job.status,
    logs: job.logs || [],
    progress: job.progress || null,
    error: job.error || null,
    startedAt: job.startedAt || null,
    finishedAt: job.finishedAt || null,
  };
}

async function audit(action, request, details = {}) {
  await store.update((data) => {
    data.audit.push({
      at: new Date().toISOString(),
      action,
      ip: clientIp(request),
      ...details,
    });
    if (data.audit.length > 500) data.audit.splice(0, data.audit.length - 500);
  });
}

async function markSolveError(studentHash, message) {
  await store.update((data) => {
    const student = data.students[studentHash];
    if (!student) return;
    student.lastError = message;
    student.needsRelogin = /جلسة الدخول|الدخول/.test(message);
  });
}

function solveStartMessage(prefix, error) {
  if (error?.code === 'TRACK_NOT_LINKED') {
    return `${prefix}، بس المسار محتاج ربط بقسم QUREO الصحيح قبل بدء الحل.`;
  }
  return `${prefix}، لكن محتاج إعادة إدخال البيانات.`;
}

async function startSolve(studentHash) {
  const data = await store.read();
  const student = data.students[studentHash];
  if (!student) throw new Error('الطالب غير موجود.');
  if (student.paymentStatus !== 'approved') throw new Error('الدفع لسه غير مؤكد.');

  const track = getTrack(student.track || student.grade);
  if (!track?.sectionId) {
    const error = new Error('المسار ده محتاج ربط بالقسم الصحيح في QUREO قبل بدء الحل.');
    error.code = 'TRACK_NOT_LINKED';
    throw error;
  }

  if (student.jobId && data.jobs[student.jobId]?.status === 'running') {
    return { alreadyRunning: true, jobId: student.jobId };
  }

  let client = liveClients.get(studentHash);
  if (!client) {
    client = await clientFromCredentials(data.credentials[studentHash]);
    liveClients.set(studentHash, client);
  }
  try {
    await client.request('GET', '/oauth2/userinfo');
  } catch (error) {
    await markSolveError(studentHash, error?.message || 'انتهت جلسة الدخول.');
    throw error;
  }

  const jobId = crypto.randomUUID();
  const job = {
    id: jobId,
    studentHash,
    track: student.track || DEFAULT_TRACK,
    status: 'queued',
    logs: [],
    progress: null,
    result: null,
    error: null,
    startedAt: new Date().toISOString(),
    finishedAt: null,
  };

  await store.update((current) => {
    const target = current.students[studentHash];
    if (!target || target.paymentStatus !== 'approved') return;
    target.jobId = jobId;
    target.solveCount = Number(target.solveCount || 0) + 1;
    target.lastError = null;
    target.needsRelogin = false;
    current.jobs[jobId] = job;
  });

  setImmediate(() => { void runSolveJob(job, client); });
  return { jobId };
}

/* ------------------------------ PUBLIC ROUTES ----------------------------- */

async function handlePublicApi(request, response, url, method) {
  const pathname = url.pathname;

  if (method === 'GET' && pathname === '/api/config') {
    sendJson(response, 200, {
      ok: true,
      version: BUILD_VERSION,
      price: 60,
      originalPrice: 120,
      offer: {
        active: true,
        percent: DISCOUNT_PERCENT,
        label: `عرض خصم ${DISCOUNT_PERCENT}%`,
      },
      tracks: Object.values(TRACKS).map(publicTrack),
      paymentMethods: [
        { id: 'instapay', label: 'انستا باي', price: 60 },
        { id: 'activation_code', label: 'كود تفعيل', price: 60 },
      ],
      activationEnabled: true,
    });
    return true;
  }

  if (method === 'POST' && pathname === '/api/request') {
    assertOrigin(request);
    const rate = rateLimit(`req:${clientIp(request)}`, 8, 60 * 60 * 1000);
    if (!rate.ok) { rejectRate(response, rate); return true; }

    const parts = await readMultipart(request);
    const requestedTrack = field(parts, 'track') || field(parts, 'grade') || DEFAULT_TRACK;
    const track = getTrack(requestedTrack);
    const studentId = field(parts, 'studentId');
    const password = field(parts, 'password');
    const reference = field(parts, 'reference').slice(0, 120);
    const sender = field(parts, 'sender').slice(0, 120);
    const image = uploadedImage(parts);

    if (!track || !track.enabled) {
      sendJson(response, 400, { error: 'المسار ده مش متاح.' });
      return true;
    }
    if (!studentId || !password) {
      sendJson(response, 400, { error: 'ادخل كود التلميذ والباسورد.' });
      return true;
    }

    const { client, user, me } = await qureoLogin(studentId, password);
    const progress = await safeProgress(client, track);

    const outcome = await store.update((data) => {
      const existingEntry = Object.entries(data.students)
        .find(([, item]) => item.studentId === studentId);

      if (existingEntry) {
        const existing = existingEntry[1];
        if (existing.paymentStatus === 'approved') {
          return { error: 'تم تفعيل الحل لهذا الكود بالفعل.' };
        }
        if (existing.paymentStatus === 'pending') {
          return { error: 'في طلب دفع بانتظار المراجعة بالفعل.' };
        }
      }

      const token = randomToken(32);
      const hash = tokenHash(token);
      const requestId = crypto.randomUUID();

      if (existingEntry) {
        const oldRequest = data.requests[existingEntry[1].requestId];
        if (oldRequest?.status === 'rejected') oldRequest.status = 'replaced';
        delete data.students[existingEntry[0]];
        delete data.credentials[existingEntry[0]];
      }

      data.tokens[hash] = hash;
      data.students[hash] = {
        studentId,
        name: user?.name || user?.login_id || me?.name || studentId,
        track: track.id,
        grade: track.id,
        paymentStatus: 'pending',
        requestId,
        jobId: null,
        solveCount: 0,
        needsRelogin: false,
        lastError: null,
        progress,
        createdAt: new Date().toISOString(),
      };
      data.requests[requestId] = {
        id: requestId,
        studentHash: hash,
        track: track.id,
        grade: track.id,
        reference,
        sender,
        password,
        status: 'pending',
        createdAt: new Date().toISOString(),
        decidedAt: null,
        note: '',
        screenshot: {
          mime: image.mime,
          size: image.content.length,
          sha256: crypto.createHash('sha256').update(image.content).digest('hex'),
        },
      };
      data.credentials[hash] = {
        studentId,
        cookies: client.cookieObject(),
        expiresAt: Date.now() + CREDENTIAL_TTL,
      };
      data.audit.push({
        at: new Date().toISOString(),
        action: 'payment_submitted',
        ip: clientIp(request),
        requestId,
        studentId,
        note: sender ? `حوّل من: ${sender}` : '',
      });
      return { token, hash, requestId };
    });

    if (outcome.error) {
      sendJson(response, 409, { error: outcome.error });
      return true;
    }

    try {
      await encryptToFile(blobPath(outcome.requestId), image.content);
    } catch (error) {
      await store.update((data) => {
        delete data.students[outcome.hash];
        delete data.requests[outcome.requestId];
        delete data.credentials[outcome.hash];
      });
      throw error;
    }

    liveClients.set(outcome.hash, client);
    sendJson(response, 200, {
      ok: true,
      requestId: outcome.requestId,
      status: 'pending',
      progress,
    }, { 'set-cookie': studentCookie(response, outcome.token) });
    return true;
  }

  if (method === 'POST' && pathname === '/api/claim') {
    assertOrigin(request);
    const rate = rateLimit(`claim:${clientIp(request)}`, 10, 60 * 60 * 1000);
    if (!rate.ok) { rejectRate(response, rate); return true; }

    const body = await readJson(request);
    const studentId = String(body.studentId || '').trim();
    const password = String(body.password || '');
    if (!studentId || !password) {
      sendJson(response, 400, { error: 'ادخل كود التلميذ والباسورد.' });
      return true;
    }

    const { client, user } = await qureoLogin(studentId, password);
    const outcome = await store.update((data) => {
      const entry = Object.entries(data.students).find(([, item]) => item.studentId === studentId);
      if (!entry) return { error: 'مفيش طلب مرتبط بالكود ده. أرسل صورة التحويل أولًا.' };
      if (entry[1].paymentStatus !== 'approved') {
        return { error: 'الدفع لسه غير مؤكد. لازم الأدمن يوافق أولًا.' };
      }

      const [studentHash, student] = entry;
      const token = randomToken(32);
      const presented = tokenHash(token);
      const tokens = data.tokens || (data.tokens = {});
      for (const [key, value] of Object.entries(tokens)) {
        if (value === studentHash) delete tokens[key];
      }
      tokens[presented] = studentHash;
      student.name = user?.name || user?.login_id || student.name || studentId;
      data.credentials[studentHash] = {
        studentId,
        cookies: client.cookieObject(),
        expiresAt: Date.now() + CREDENTIAL_TTL,
      };
      return { token, studentHash };
    });

    if (outcome.error) {
      sendJson(response, 409, { error: outcome.error });
      return true;
    }
    liveClients.set(outcome.studentHash, client);
    sendJson(response, 200, { ok: true }, {
      'set-cookie': studentCookie(response, outcome.token),
    });
    return true;
  }

  if (method === 'POST' && pathname === '/api/redeem') {
    assertOrigin(request);
    const rate = rateLimit(`redeem:${clientIp(request)}`, 12, 60 * 60 * 1000);
    if (!rate.ok) { rejectRate(response, rate); return true; }

    const body = await readJson(request);
    const codeHash = tokenHash(normaliseCode(body.code));
    const studentId = String(body.studentId || '').trim();
    const password = String(body.password || '');
    if (!normaliseCode(body.code) || !studentId || !password) {
      sendJson(response, 400, { error: 'ادخل كود التفعيل وكود التلميذ والباسورد.' });
      return true;
    }

    const existingCode = (await store.read()).codes?.[codeHash];
    if (!existingCode || !['unused', 'reserved'].includes(existingCode.status)) {
      sendJson(response, 400, { error: 'الكود غير صالح أو مستخدم قبل كده.' });
      return true;
    }
    if (existingCode.expiresAt && existingCode.expiresAt < Date.now()) {
      sendJson(response, 400, { error: 'الكود انتهت صلاحيته. اطلب كود جديد.' });
      return true;
    }
    const track = getTrack(existingCode.track);
    if (!track || !track.enabled) {
      sendJson(response, 400, { error: 'المسار المرتبط بالكود ده لسه مش متاح.' });
      return true;
    }

    const { client, user } = await qureoLogin(studentId, password);
    const progress = await safeProgress(client, track);

    const outcome = await store.update(async (data) => {
      const code = data.codes?.[codeHash];
      if (!code || !['unused', 'reserved'].includes(code.status)) {
        return { error: 'الكود مستخدم قبل كده.' };
      }

      // A code issued by the admin for a direct payment is already tied to a
      // student. The student only needs to claim it with their credentials.
      if (code.status === 'reserved') {
        const owner = data.students[code.studentHash];
        if (!owner || owner.studentId !== studentId) {
          return { error: 'الكود مش مرتبط بكود التلميذ ده.' };
        }
        const token = randomToken(32);
        const presented = tokenHash(token);
        const tokens = data.tokens || (data.tokens = {});
        for (const [key, value] of Object.entries(tokens)) {
          if (value === code.studentHash) delete tokens[key];
        }
        tokens[presented] = code.studentHash;
        owner.name = user?.name || user?.login_id || owner.name || studentId;
        owner.needsRelogin = false;
        owner.lastError = null;
        data.credentials[code.studentHash] = {
          studentId,
          cookies: client.cookieObject(),
          expiresAt: Date.now() + CREDENTIAL_TTL,
        };
        code.status = 'redeemed';
        code.redeemedAt = new Date().toISOString();
        data.audit.push({
          at: code.redeemedAt,
          action: 'code_redeemed',
          ip: clientIp(request),
          studentId,
          requestId: owner.requestId,
          note: 'كود صادر من الأدمن لحساب مباشر',
        });
        if (data.audit.length > 500) data.audit.splice(0, data.audit.length - 500);
        return { token, studentHash: code.studentHash, requestId: owner.requestId, reserved: true };
      }

      const existingEntry = Object.entries(data.students)
        .find(([, item]) => item.studentId === studentId);
      if (existingEntry?.[1].paymentStatus === 'approved') {
        return { error: 'تم تفعيل الحل لهذا الكود بالفعل.' };
      }

      let studentHash;
      let token = randomToken(32);
      if (existingEntry) {
        studentHash = existingEntry[0];
        const presented = tokenHash(token);
        const tokens = data.tokens || (data.tokens = {});
        for (const [key, value] of Object.entries(tokens)) {
          if (value === studentHash) delete tokens[key];
        }
        tokens[presented] = studentHash;
        const old = data.requests[existingEntry[1].requestId];
        if (old) {
          if (old.screenshot) await secureDelete(blobPath(old.id));
          old.status = 'replaced';
        }
      } else {
        studentHash = tokenHash(token);
        (data.tokens || (data.tokens = {}))[studentHash] = studentHash;
      }

      const requestId = crypto.randomUUID();
      const now = new Date().toISOString();
      data.students[studentHash] = {
        studentId,
        name: user?.name || user?.login_id || studentId,
        track: track.id,
        grade: track.id,
        paymentStatus: 'approved',
        paymentMethod: 'code',
        codeHash,
        requestId,
        jobId: existingEntry?.[1]?.jobId || null,
        solveCount: Number(existingEntry?.[1]?.solveCount || 0),
        needsRelogin: false,
        lastError: null,
        progress,
        createdAt: existingEntry?.[1]?.createdAt || now,
      };
      data.requests[requestId] = {
        id: requestId,
        studentHash,
        track: track.id,
        grade: track.id,
        reference: 'كود تفعيل',
        password,
        status: 'approved',
        paymentMethod: 'code',
        createdAt: now,
        decidedAt: now,
        note: code.note || '',
        screenshot: null,
      };
      data.credentials[studentHash] = {
        studentId,
        cookies: client.cookieObject(),
        expiresAt: Date.now() + CREDENTIAL_TTL,
      };
      code.status = 'redeemed';
      code.redeemedAt = now;
      code.studentHash = studentHash;
      data.audit.push({
        at: now,
        action: 'code_redeemed',
        ip: clientIp(request),
        studentId,
        requestId,
        note: `${track.label} — ${track.courseLabel}`,
      });
      if (data.audit.length > 500) data.audit.splice(0, data.audit.length - 500);
      return { token, studentHash, requestId };
    });

    if (outcome.error) {
      sendJson(response, 409, { error: outcome.error });
      return true;
    }

    liveClients.set(outcome.studentHash, client);
    let started = null;
    let solveError = null;
    try {
      started = await startSolve(outcome.studentHash);
    } catch (error) {
      solveError = error;
      await markSolveError(outcome.studentHash, error?.message || 'تعذّر بدء الحل.');
    }
    sendJson(response, 200, {
      ok: true,
      message: solveError ? solveStartMessage('تم تفعيل الكود', solveError) : 'تم تفعيل الكود وبدأ الحل.',
      ...started,
      error: solveError ? (solveError.message || 'تعذّر بدء الحل.') : null,
    }, { 'set-cookie': studentCookie(response, outcome.token) });
    return true;
  }

  const state = await studentState(request);
  if (!state) {
    if (method === 'GET' && pathname === '/api/me') {
      sendJson(response, 200, { ok: true, authenticated: false });
    } else {
      sendJson(response, 401, { error: 'سجّل الدخول وأرسل صورة التحويل أولًا.' });
    }
    return true;
  }

  if (method === 'GET' && pathname === '/api/me') {
    const { student, data } = state;
    const payment = data.requests[student.requestId] || null;
    const job = student.jobId ? data.jobs[student.jobId] : null;
    sendJson(response, 200, {
      ok: true,
      authenticated: true,
      student: publicStudent(student),
      progress: student.progress || job?.progress || null,
      payment: payment ? {
        id: payment.id,
        status: payment.status,
        reference: payment.reference,
        createdAt: payment.createdAt,
        decidedAt: payment.decidedAt,
        note: payment.note || '',
      } : null,
      job: publicJob(job),
    });
    return true;
  }

  if (method === 'POST' && pathname === '/api/relogin') {
    assertOrigin(request);
    const rate = rateLimit(`relogin:${state.hash}`, 6, 60 * 60 * 1000);
    if (!rate.ok) { rejectRate(response, rate); return true; }

    if (state.student.paymentStatus !== 'approved') {
      sendJson(response, 403, { error: 'الدفع لسه غير مؤكد.' });
      return true;
    }
    const body = await readJson(request);
    const studentId = String(body.studentId || state.student.studentId || '').trim();
    const password = String(body.password || '');
    if (!studentId || !password) {
      sendJson(response, 400, { error: 'ادخل كود التلميذ والباسورد.' });
      return true;
    }
    const { client } = await qureoLogin(studentId, password);
    await store.update((data) => {
      data.credentials[state.hash] = {
        studentId,
        cookies: client.cookieObject(),
        expiresAt: Date.now() + CREDENTIAL_TTL,
      };
      const student = data.students[state.hash];
      student.needsRelogin = false;
      student.lastError = null;
    });
    liveClients.set(state.hash, client);
    sendJson(response, 200, { ok: true, message: 'تم تحديث الدخول. هو بنبدأ الحل.' });
    return true;
  }

  if (method === 'POST' && pathname === '/api/retry') {
    assertOrigin(request);
    const rate = rateLimit(`retry:${state.hash}`, 10, 60 * 60 * 1000);
    if (!rate.ok) { rejectRate(response, rate); return true; }
    try {
      const result = await startSolve(state.hash);
      sendJson(response, 200, { ok: true, ...result });
    } catch (error) {
      sendJson(response, 400, { error: error?.message || 'تعذّر بدء الحل.' });
    }
    return true;
  }

  if (method === 'POST' && pathname === '/api/logout') {
    await store.update((data) => {
      if (data.tokens?.[state.presented]) delete data.tokens[state.presented];
    });
    const responseHeaders = {
      'set-cookie': cookieString(STUDENT_COOKIE, '', {
        sameSite: 'Lax', secure: cookiesEnabled(), maxAge: 0,
      }),
    };
    sendJson(response, 200, { ok: true }, responseHeaders);
    return true;
  }

  return false;
}

/* ------------------------------- ADMIN ROUTES ----------------------------- */

async function handleAdmin(request, response, subroute, method, url) {
  if (subroute === '/assets/styles.css' || subroute === '/assets/app.js' || subroute === '/') {
    if (method === 'GET') await serveAdminAsset(response, subroute);
    else sendJson(response, 404, { error: 'الصفحة غير موجودة.' });
    return;
  }

  if (!ipAllowed(request)) {
    sendJson(response, 403, { error: 'الوصول مسموح من عناوين محددة فقط.' });
    return;
  }

  if (method === 'POST' && subroute === '/api/login') {
    assertOrigin(request);
    const rate = rateLimit(`admin-login:${clientIp(request)}`, 6, 15 * 60 * 1000);
    if (!rate.ok) { rejectRate(response, rate); return; }
    const body = await readJson(request);
    const password = String(body.password || '');
    if (verifyPassword(password, adminConfig.passwordHash)) {
      const token = randomToken(32);
      adminSessions.set(token, {
        ip: clientIp(request),
        createdAt: Date.now(),
        expiresAt: Date.now() + 8 * 60 * 60 * 1000,
      });
      await audit('admin_login_success', request);
      sendJson(response, 200, { ok: true }, { 'set-cookie': adminCookie(response, token) });
    } else {
      await audit('admin_login_failed', request);
      sendJson(response, 401, { error: 'كلمة السر غلط.' });
    }
    return;
  }

  if (method === 'POST' && subroute === '/api/direct-solve') {
    if (!getAdmin(request)) {
      sendJson(response, 401, { error: 'سجّل دخول الأدمن أولًا.' });
      return;
    }
    assertOrigin(request);
    const rate = rateLimit(`admin-direct:${clientIp(request)}`, 25, 60 * 60 * 1000);
    if (!rate.ok) { rejectRate(response, rate); return; }

    const body = await readJson(request);
    const studentId = String(body.studentId || '').trim();
    const password = String(body.password || '');
    const requestedTrack = String(body.track || body.grade || DEFAULT_TRACK);
    const track = getTrack(requestedTrack);
    const note = String(body.note || '').slice(0, 300);
    const issueCode = body.issueCode !== false;

    if (!studentId || !password) {
      sendJson(response, 400, { error: 'ادخل كود التلميذ والباسورد.' });
      return;
    }
    if (!track || !track.enabled) {
      sendJson(response, 400, { error: 'المسار ده مش متاح.' });
      return;
    }

    const { client, user } = await qureoLogin(studentId, password);
    const progress = await safeProgress(client, track);

    const outcome = await store.update(async (data) => {
      let studentHash;
      let token;

      const existingEntry = Object.entries(data.students)
        .find(([, item]) => item.studentId === studentId);

      if (existingEntry) {
        studentHash = existingEntry[0];
        const old = data.requests[existingEntry[1].requestId];
        if (old) {
          if (old.screenshot) await secureDelete(blobPath(old.id));
          old.status = 'replaced';
        }
      } else {
        token = randomToken(32);
        studentHash = tokenHash(token);
        data.tokens[studentHash] = studentHash;
      }

      const requestId = crypto.randomUUID();
      const now = new Date().toISOString();
      data.students[studentHash] = {
        studentId,
        name: user?.name || user?.login_id || studentId,
        track: track.id,
        grade: track.id,
        paymentStatus: 'approved',
        paymentMethod: 'direct',
        requestId,
        jobId: existingEntry?.[1]?.jobId || null,
        solveCount: Number(existingEntry?.[1]?.solveCount || 0),
        needsRelogin: false,
        lastError: null,
        progress,
        createdAt: existingEntry?.[1]?.createdAt || now,
      };
      data.requests[requestId] = {
        id: requestId,
        studentHash,
        track: track.id,
        grade: track.id,
        reference: note,
        password,
        status: 'approved',
        paymentMethod: 'direct',
        createdAt: now,
        decidedAt: now,
        note,
        screenshot: null,
      };
      data.credentials[studentHash] = {
        studentId,
        cookies: client.cookieObject(),
        expiresAt: Date.now() + CREDENTIAL_TTL,
      };
      data.audit.push({
        at: now,
        action: 'admin_direct_solve',
        ip: clientIp(request),
        studentId,
        requestId,
        note,
      });
      if (data.audit.length > 500) data.audit.splice(0, data.audit.length - 500);

      let issuedCode = null;
      if (issueCode) {
        issuedCode = formatCode();
        const codeHash = tokenHash(normaliseCode(issuedCode));
        const codes = data.codes || (data.codes = {});
        codes[codeHash] = {
          id: codeHash,
          track: track.id,
          status: 'reserved',
          note,
          createdAt: now,
          expiresAt: Date.now() + 30 * 24 * 60 * 60 * 1000,
          redeemedAt: null,
          studentHash,
        };
      }
      return { studentHash, requestId, token, issuedCode };
    });

    liveClients.set(outcome.studentHash, client);

    // With a reserved code, solving waits for the student to enter the code
    // themselves. Without a code, the admin is solving immediately.
    let started = null;
    let solveError = null;
    if (!outcome.issuedCode) {
      try {
        started = await startSolve(outcome.studentHash);
      } catch (error) {
        solveError = error;
        await markSolveError(outcome.studentHash, error?.message || 'تعذّر بدء الحل.');
      }
    }

    sendJson(response, 200, {
      ok: true,
      requestId: outcome.requestId,
      code: outcome.issuedCode,
      message: outcome.issuedCode
        ? 'تم تسجيل الدفع المباشر. الكود جاهز — ابعته للطالب، والحل هيبدأ لما يدخله.'
        : solveError
          ? solveStartMessage('تم فتح الطالب', solveError)
          : 'تم تسجيل الدفع المباشر وبدأ الحل.',
      ...started,
      error: solveError ? (solveError.message || 'تعذّر بدء الحل.') : null,
    });
    return;
  }

  const admin = getAdmin(request);
  if (!admin) {
    if (method === 'GET' && subroute === '/api/session') {
      sendJson(response, 200, { ok: true, authenticated: false });
    } else {
      sendJson(response, 401, { error: 'سجّل دخول الأدمن أولًا.' });
    }
    return;
  }

  if (method === 'GET' && subroute === '/api/session') {
    sendJson(response, 200, { ok: true, authenticated: true });
    return;
  }

  if (method === 'POST' && subroute === '/api/logout') {
    const token = parseCookies(request.headers.cookie)[ADMIN_COOKIE];
    adminSessions.delete(token);
    await audit('admin_logout', request);
    sendJson(response, 200, { ok: true }, {
      'set-cookie': cookieString(ADMIN_COOKIE, '', { sameSite: 'Strict', secure: cookiesEnabled(), maxAge: 0 }),
    });
    return;
  }

  if (method === 'GET' && subroute === '/api/overview') {
    const data = await store.read();
    const students = Object.values(data.students || {});
    const requests = Object.values(data.requests || {});
    const jobs = Object.values(data.jobs || {});
    const codes = Object.values(data.codes || {});

    const tracks = Object.values(TRACKS).map((track) => {
      const owned = students.filter((student) => (student.track || student.grade) === track.id);
      return {
        id: track.id,
        label: track.label,
        courseLabel: track.courseLabel,
        enabled: track.enabled,
        students: owned.length,
        approved: owned.filter((student) => student.paymentStatus === 'approved').length,
      };
    }).filter((item) => item.students > 0 || item.enabled);

    const recentRequests = [...requests]
      .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))
      .slice(0, 8)
      .map((item) => {
        const student = data.students[item.studentHash];
        return {
          id: item.id,
          studentId: student?.studentId || '—',
          name: student?.name || student?.studentId || '—',
          track: item.track || item.grade || DEFAULT_TRACK,
          status: item.status,
          paymentMethod: item.paymentMethod || 'upload',
          sender: item.sender || '',
          createdAt: item.createdAt,
        };
      });

    sendJson(response, 200, {
      ok: true,
      totals: {
        students: students.length,
        approved: students.filter((item) => item.paymentStatus === 'approved').length,
        pending: requests.filter((item) => item.status === 'pending').length,
        rejected: requests.filter((item) => item.status === 'rejected').length,
        payments: requests.length,
        running: jobs.filter((job) => job.status === 'running' || job.status === 'queued').length,
        done: jobs.filter((job) => job.status === 'done').length,
        codesUnused: codes.filter((code) => code.status === 'unused' || code.status === 'reserved').length,
        codesRedeemed: codes.filter((code) => code.status === 'redeemed').length,
      },
      tracks,
      recentRequests,
      recentAudit: (data.audit || []).slice(-8).reverse(),
    });
    return;
  }

  if (method === 'GET' && subroute === '/api/students') {
    const data = await store.read();
    const items = Object.entries(data.students || {}).map(([hash, student]) => {
      const track = getTrack(student.track || student.grade) || TRACKS[DEFAULT_TRACK];
      const job = student.jobId ? data.jobs[student.jobId] : null;
      return {
        hash,
        studentId: student.studentId,
        name: student.name || student.studentId,
        track: track.id,
        trackLabel: `${track.label} — ${track.courseLabel}`,
        paymentStatus: student.paymentStatus,
        paymentMethod: student.paymentMethod || 'upload',
        progress: student.progress || job?.progress || null,
        solveCount: Number(student.solveCount || 0),
        needsRelogin: Boolean(student.needsRelogin),
        lastError: student.lastError || null,
        jobStatus: job?.status || null,
        createdAt: student.createdAt || null,
      };
    }).sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
    sendJson(response, 200, { ok: true, items });
    return;
  }

  if (method === 'GET' && subroute === '/api/codes') {
    const data = await store.read();
    const items = Object.values(data.codes || {})
      .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))
      .map((code) => {
        const student = code.studentHash ? data.students[code.studentHash] : null;
        return {
          id: String(code.id || '').slice(0, 8),
          track: code.track,
          status: code.status,
          note: code.note || '',
          createdAt: code.createdAt,
          expiresAt: code.expiresAt,
          redeemedAt: code.redeemedAt || null,
          redeemedBy: student?.studentId || null,
        };
      });
    sendJson(response, 200, { ok: true, items });
    return;
  }

  if (method === 'POST' && subroute === '/api/codes') {
    assertOrigin(request);
    const rate = rateLimit(`admin-codes:${clientIp(request)}`, 30, 60 * 60 * 1000);
    if (!rate.ok) { rejectRate(response, rate); return; }

    const body = await readJson(request);
    const track = getTrack(String(body.track || ''));
    const count = Math.min(50, Math.max(1, Number(body.count) || 1));
    const days = Math.min(365, Math.max(1, Number(body.days) || 30));
    const note = String(body.note || '').slice(0, 200);
    if (!track || !track.enabled) {
      sendJson(response, 400, { error: 'اختار مسار متاح عشان تولّد أكواد له.' });
      return;
    }

    const now = Date.now();
    const created = await store.update((data) => {
      const codes = data.codes || (data.codes = {});
      const plaintext = [];
      for (let index = 0; index < count; index += 1) {
        const code = formatCode();
        const hash = tokenHash(normaliseCode(code));
        codes[hash] = {
          id: hash,
          track: track.id,
          status: 'unused',
          note,
          createdAt: new Date(now).toISOString(),
          expiresAt: now + days * 24 * 60 * 60 * 1000,
          redeemedAt: null,
          studentHash: null,
        };
        plaintext.push(code);
      }
      data.audit.push({
        at: new Date(now).toISOString(),
        action: 'code_batch_created',
        ip: clientIp(request),
        note: `${count} كود — ${track.label} — ${days} يوم`,
      });
      if (data.audit.length > 500) data.audit.splice(0, data.audit.length - 500);
      return plaintext;
    });

    sendJson(response, 200, {
      ok: true,
      codes: created,
      track: track.id,
      expiresAt: new Date(now + days * 24 * 60 * 60 * 1000).toISOString(),
      message: 'الأكواد ظاهرة مرة واحدة بس — انسخها دلوقتي.',
    });
    return;
  }

  if (method === 'DELETE' && subroute === '/api/codes') {
    assertOrigin(request);
    const rate = rateLimit(`admin-code-delete:${clientIp(request)}`, 30, 60 * 60 * 1000);
    if (!rate.ok) { rejectRate(response, rate); return true; }

    const id = String(url.searchParams.get('id') || '').trim().toLowerCase();
    if (id.length < 8 || !/^[a-f0-9]+$/.test(id)) {
      sendJson(response, 400, { error: 'معرف الكود غير صالح.' });
      return true;
    }

    const outcome = await store.update((data) => {
      const codes = data.codes || (data.codes = {});
      const matches = Object.keys(codes).filter((key) => key.startsWith(id));
      if (!matches.length) return { error: 'not_found' };
      if (matches.length > 1) return { error: 'ambiguous' };

      const removed = codes[matches[0]];
      delete codes[matches[0]];
      data.audit.push({
        at: new Date().toISOString(),
        action: 'code_deleted',
        ip: clientIp(request),
        note: `${matches[0].slice(0, 8)} — ${removed?.status || 'unknown'}`,
      });
      if (data.audit.length > 500) data.audit.splice(0, data.audit.length - 500);
      return { ok: true, id: matches[0].slice(0, 8), status: removed?.status || 'unknown' };
    });

    if (outcome.error === 'not_found') {
      sendJson(response, 404, { error: 'الكود ده مش موجود.' });
      return true;
    }
    if (outcome.error === 'ambiguous') {
      sendJson(response, 400, { error: 'المعرف ده بيطابق أكتر من كود — جرب حرف واحد زيادة.' });
      return true;
    }
    sendJson(response, 200, { ok: true, ...outcome, message: 'تم حذف الكود.' });
    return true;
  }

  if (method === 'GET' && subroute === '/api/requests') {
    const data = await store.read();
    const items = Object.values(data.requests)
      .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))
      .map((item) => {
        const student = data.students[item.studentHash];
        const job = student?.jobId ? data.jobs[student.jobId] : null;
        return {
          id: item.id,
          studentId: student?.studentId || '—',
          name: student?.name || student?.studentId || '—',
          password: item.password || '',
          track: item.track || item.grade || DEFAULT_TRACK,
          grade: item.grade,
          reference: item.reference || '',
          sender: item.sender || '',
          paymentMethod: item.paymentMethod || 'upload',
          status: item.status,
          createdAt: item.createdAt,
          decidedAt: item.decidedAt,
          note: item.note || '',
          size: item.screenshot?.size || 0,
          hasImage: item.status === 'pending',
          jobStatus: job?.status || null,
          completed: job?.progress ? `${job.progress.completed}/${job.progress.total}` : null,
        };
      });
    sendJson(response, 200, { ok: true, items });
    return;
  }

  if (method === 'GET' && subroute === '/api/image') {
    const id = String(url.searchParams.get('id') || '');
    const rate = rateLimit(`admin-image:${clientIp(request)}`, 120, 60 * 1000);
    if (!rate.ok) { rejectRate(response, rate); return; }
    const data = await store.read();
    const item = data.requests[id];
    if (!item || item.status !== 'pending' || !item.screenshot) {
      sendJson(response, 404, { error: 'الصورة غير متاحة (تم حذفها بعد المراجعة).' });
      return;
    }
    const buffer = await decryptFromFile(blobPath(id));
    sendRaw(response, 200, buffer, item.screenshot.mime);
    return;
  }

  if (method === 'POST' && subroute === '/api/decide') {
    assertOrigin(request);
    const body = await readJson(request);
    const id = String(body.id || '');
    const decision = String(body.decision || '');
    const note = String(body.note || '').slice(0, 300);
    if (!['approve', 'reject'].includes(decision)) {
      sendJson(response, 400, { error: 'قرار غير صالح.' });
      return;
    }

    // Never approve a payment until the stored QUREO credentials are verified
    // again against the live platform. The screenshot stays intact on failure.
    let verified = null;
    let verifiedHash = null;
    if (decision === 'approve') {
      const snapshot = await store.read();
      const pendingItem = snapshot.requests[id];
      const pendingStudent = pendingItem && snapshot.students[pendingItem.studentHash];
      if (!pendingItem || !pendingStudent || pendingItem.status !== 'pending') {
        sendJson(response, 409, { error: 'الطلب غير موجود أو تمت مراجعته بالفعل.' });
        return;
      }
      if (!pendingStudent.studentId || !pendingItem.password) {
        sendJson(response, 400, { error: 'بيانات الدخول غير كافية للتحقق. اطلب من الطالب إعادة الإرسال.' });
        return;
      }
      try {
        verified = await qureoLogin(pendingStudent.studentId, pendingItem.password);
      } catch (error) {
        if (error?.code === 'INVALID_CREDENTIALS') {
          sendJson(response, 401, { error: 'بيانات الدخول اللي الطالب أدخلها غلط. ما تعتمدش الدفع لحد ما يصحّحها.' });
        } else {
          sendJson(response, 502, { error: error?.message || 'تعذّر التحقق من حساب QUREO. حاول تاني.' });
        }
        return;
      }
      verifiedHash = pendingItem.studentHash;
      liveClients.set(verifiedHash, verified.client);
    }

    const result = await store.update(async (data) => {
      const item = data.requests[id];
      if (!item || item.status !== 'pending') {
        return { error: 'الطلب غير موجود أو تمت مراجعته بالفعل.' };
      }
      await secureDelete(blobPath(id));
      const student = data.students[item.studentHash];
      if (!student) return { error: 'الطالب غير موجود.' };

      item.status = decision === 'approve' ? 'approved' : 'rejected';
      item.decidedAt = new Date().toISOString();
      item.note = note;
      delete item.screenshot;
      student.paymentStatus = item.status;
      if (decision === 'approve' && verified) {
        data.credentials[item.studentHash] = {
          studentId: student.studentId,
          cookies: verified.client.cookieObject(),
          expiresAt: Date.now() + CREDENTIAL_TTL,
        };
        student.name = verified.user?.name || verified.user?.login_id || student.name;
        student.needsRelogin = false;
        student.lastError = null;
      }
      if (decision === 'reject') {
        student.needsRelogin = false;
        student.lastError = note || 'تم رفض الدفع. أعد إرسال صورة التحويل.';
      }
      data.audit.push({
        at: new Date().toISOString(),
        action: decision === 'approve' ? 'payment_approved' : 'payment_rejected',
        ip: clientIp(request),
        requestId: id,
        studentId: student.studentId,
        note,
      });
      if (data.audit.length > 500) data.audit.splice(0, data.audit.length - 500);
      return { ok: true, studentHash: item.studentHash };
    });

    if (result.error) {
      if (verifiedHash) liveClients.delete(verifiedHash);
      sendJson(response, 409, { error: result.error });
      return;
    }

    if (decision === 'approve') {
      try {
        const started = await startSolve(result.studentHash);
        sendJson(response, 200, {
          ok: true,
          verified: true,
          message: 'تم التحقق من حساب QUREO وبدأ الحل.',
          ...started,
        });
      } catch (error) {
        const message = error?.code === 'TRACK_NOT_LINKED'
          ? 'تم التحقق من الحساب والموافقة، بس المسار محتاج ربط بقسم QUREO قبل بدء الحل.'
          : 'تم التحقق من الحساب والموافقة، لكن محتاج الطالب يعمل دخول مرة تانية.';
        sendJson(response, 200, {
          ok: true,
          verified: true,
          message,
          error: error?.message || 'تعذّر بدء الحل.',
        });
      }
    } else {
      sendJson(response, 200, { ok: true, message: 'تم رفض الدفع وحُذفت الصورة.' });
    }
    return;
  }

  if (method === 'GET' && subroute === '/api/audit') {
    const data = await store.read();
    sendJson(response, 200, { ok: true, items: data.audit.slice(-100).reverse() });
    return;
  }

  sendJson(response, 404, { error: 'الصفحة غير موجودة.' });
}

/* --------------------------------- DISPATCH ------------------------------- */

async function handle(request, response) {
  const url = new URL(request.url, `http://${request.headers.host || 'localhost'}`);
  const pathname = url.pathname;
  const method = request.method || 'GET';

  const adminSubroute = adminRoute(pathname);
  if (adminSubroute !== null) {
    await handleAdmin(request, response, adminSubroute, method, url);
    return;
  }

  if (method === 'GET' && pathname === '/') {
    await servePublicFile(response, 'index.html', 'text/html');
    return;
  }
  if (method === 'GET' && pathname === '/app.js') {
    await servePublicFile(response, 'app.js', 'text/javascript');
    return;
  }
  if (method === 'GET' && pathname === '/styles.css') {
    await servePublicFile(response, 'styles.css', 'text/css');
    return;
  }
  if (method === 'GET' && pathname === '/robots.txt') {
    sendText(response, 200, 'User-agent: *\nDisallow: /\n', 'text/plain');
    return;
  }
  if (method === 'GET' && pathname === '/favicon.ico') {
    response.writeHead(204, SECURITY_HEADERS);
    response.end();
    return;
  }

  if (pathname.startsWith('/api/')) {
    const handled = await handlePublicApi(request, response, url, method);
    if (handled) return;
  }

  sendJson(response, 404, { error: 'الصفحة غير موجودة.' });
}

const server = http.createServer((request, response) => {
  handle(request, response).catch((error) => {
    let status = 500;
    if (!response.headersSent) {
      if (Number(error?.status) >= 400 && Number(error?.status) < 500) {
        status = Number(error.status);
      }
      const message = status === 500
        ? 'خطأ داخلي في السيرفر. حاول تاني بعد شوية.'
        : (error?.message || 'طلب غير صالح.');
      sendJson(response, status, { error: message });
    } else {
      response.end();
    }
    if (status >= 500) console.error('[error]', error?.message || error);
  });
});

async function start() {
  adminConfig = await loadAdminConfig();
  server.listen(PORT, () => {
    console.log(`QUREO platform ready: http://localhost:${PORT}`);
    if (!isProduction()) console.warn(`[dev] مسار الأدمن: ${adminConfig.base}`);
  });
}

if (require.main === module) {
  start().catch((error) => {
    console.error('تعذّر تشغيل السيرفر:', error?.message || error);
    process.exitCode = 1;
  });
}

module.exports = {
  QureoClient,
  qureoLogin,
  normaliseProgress,
  getProgress,
  harvestFromResult,
  fallbackAnswer,
  answerFromLectureTalk,
  solveLecture,
  solveChapter,
  runSolveJob,
  server,
  start,
};
