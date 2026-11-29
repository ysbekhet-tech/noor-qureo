'use strict';

// Adds clearly-labelled demo data to the encrypted store so the admin screens
// are easy to inspect. No real QUREO credentials or student IDs are used.
// Run:  npm run seed:demo
// Clear: npm run demo:clear

const fs = require('node:fs/promises');
const path = require('node:path');
const zlib = require('node:zlib');
const { DATA_DIR, encryptToFile, tokenHash } = require('../lib/crypto');
const { EncryptedStore } = require('../lib/store');

const store = new EncryptedStore();
const BLOB_DIR = path.join(DATA_DIR, 'blobs');
const CLEAR = process.argv.includes('--clear');
const now = Date.now();

const iso = (offset = 0) => new Date(now + offset).toISOString();
const day = 24 * 60 * 60 * 1000;
const studentHash = (key) => tokenHash(`noor-demo-student-${key}`);
const codeHash = (key) => tokenHash(`noor-demo-code-${key}`);
const requestId = (key) => `demo-request-${key}`;
const jobId = (key) => `demo-job-${key}`;

function progress(total, completed) {
  const chapters = [];
  for (let index = 0; index < total; index += 1) {
    const done = index < completed;
    chapters.push({
      chapterId: `demo-chapter-${index + 1}`,
      seq: index + 1,
      completed: done,
      completedAt: done ? iso(-day) : null,
      diamond: done ? 5 : 0,
      bestCorrectCount: done ? 5 : 0,
    });
  }
  return {
    course: 'demo',
    total,
    completed,
    diamonds: completed * 5,
    maxDiamonds: total * 5,
    chapters,
  };
}

const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let index = 0; index < 256; index += 1) {
    let value = index;
    for (let bit = 0; bit < 8; bit += 1) {
      value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    }
    table[index] = value;
  }
  return table;
})();

function crc32(buffer) {
  let value = 0xffffffff;
  for (const byte of buffer) {
    value = CRC_TABLE[(value ^ byte) & 0xff] ^ (value >>> 8);
  }
  return (value ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const name = Buffer.from(type, 'ascii');
  const checksum = Buffer.alloc(4);
  checksum.writeUInt32BE(crc32(Buffer.concat([name, data])), 0);
  return Buffer.concat([length, name, data, checksum]);
}

function demoPng() {
  const width = 24;
  const height = 24;
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 2;

  const rows = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y += 1) {
    const start = y * (width * 3 + 1);
    rows[start] = 0;
    for (let x = 0; x < width; x += 1) {
      const index = start + 1 + x * 3;
      const border = x < 2 || y < 2 || x >= width - 2 || y >= height - 2;
      rows[index] = border ? 15 : 79;
      rows[index + 1] = border ? 23 : 70;
      rows[index + 2] = border ? 42 : 229;
    }
  }

  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', header),
    pngChunk('IDAT', zlib.deflateSync(rows)),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function stripDemo(data) {
  for (const [hash, student] of Object.entries(data.students || {})) {
    if (!student.demo) continue;
    delete data.students[hash];
    delete data.credentials?.[hash];
    delete data.tokens?.[hash];
  }
  for (const [id, request] of Object.entries(data.requests || {})) {
    if (request.demo) delete data.requests[id];
  }
  for (const [id, job] of Object.entries(data.jobs || {})) {
    if (job.demo) delete data.jobs[id];
  }
  for (const [hash, code] of Object.entries(data.codes || {})) {
    if (code.demo) delete data.codes[hash];
  }
  data.audit = (data.audit || []).filter((event) => !event.demo && !String(event.note || '').startsWith('[DEMO]'));
  delete data.demoSeed;
}

async function removeDemoBlobs() {
  const files = await fs.readdir(BLOB_DIR).catch(() => []);
  await Promise.all(files
    .filter((name) => name.startsWith('demo-request-'))
    .map((name) => fs.unlink(path.join(BLOB_DIR, name)).catch(() => {})));
}

function pushAudit(data, action, note, extra = {}) {
  data.audit.push({
    demo: true,
    at: iso(extra.offset || 0),
    action,
    ip: '127.0.0.1',
    note: `[DEMO] ${note}`,
    ...extra,
  });
  if (data.audit.length > 500) data.audit.splice(0, data.audit.length - 500);
}

const STUDENTS = [
  { key: 's1', id: 'DEMO-1001', name: 'أحمد DEMO', track: 'grade1_js', status: 'approved', method: 'upload', chapters: [42, 42], job: 'done', solves: 1 },
  { key: 's2', id: 'DEMO-1002', name: 'مريم DEMO', track: 'grade2_py', status: 'approved', method: 'upload', chapters: [25, 10], job: 'running', solves: 1 },
  { key: 's3', id: 'DEMO-1003', name: 'يوسف DEMO', track: 'grade2_js', status: 'approved', method: 'upload', chapters: [54, 54], job: null, solves: 2, needsRelogin: true },
  { key: 's4', id: 'DEMO-1004', name: 'سارة DEMO', track: 'full_qureo', status: 'pending', method: 'upload', chapters: [79, 12], job: null },
  { key: 's5', id: 'DEMO-1005', name: 'عمر DEMO', track: 'sprix', status: 'pending', method: 'upload', chapters: [22, 0], job: null },
  { key: 's6', id: 'DEMO-1006', name: 'ليان DEMO', track: 'royal', status: 'rejected', method: 'upload', chapters: [101, 4], job: null },
  { key: 's7', id: 'DEMO-1007', name: 'كرم DEMO', track: 'sphinx', status: 'approved', method: 'direct', chapters: [30, 8], job: 'error', solves: 1 },
  { key: 's8', id: 'DEMO-1008', name: 'نور DEMO', track: 'checker', status: 'approved', method: 'direct', chapters: [0, 0], job: null },
];

const CODES = [
  { key: 'c1', track: 'grade1_js', status: 'unused', note: 'كود تجريبي غير مستخدم' },
  { key: 'c2', track: 'grade2_py', status: 'unused', note: 'كود تجريبي للصف الثاني' },
  { key: 'c3', track: 'sphinx', status: 'reserved', student: 's7', note: 'كود محجوز لطالب مباشر' },
  { key: 'c4', track: 'grade2_py', status: 'redeemed', student: 's2', note: 'كود مُفعّل من طالب' },
  { key: 'c5', track: 'full_qureo', status: 'expired', note: 'كود منتهي الصلاحية' },
];

async function seed() {
  const image = demoPng();
  const imageHash = tokenHash(image.toString('base64'));
  await removeDemoBlobs();
  await Promise.all(['s4', 's5'].map((key) => encryptToFile(path.join(BLOB_DIR, `${requestId(key)}.enc`), image)));

  await store.update((data) => {
    stripDemo(data);
    data.demoSeed = {
      version: 1,
      seededAt: iso(),
      note: 'بيانات تجريبية واضحة — مش طلاب حقيقيين ومفيش بيانات دخول حقيقية لـ QUREO.',
    };

    for (const item of STUDENTS) {
      const hash = studentHash(item.key);
      const rid = requestId(item.key);
      const requestStatus = item.status;
      const password = `DEMO_PASS_NOT_REAL_${item.key.toUpperCase()}`;
      const created = iso(-(12 - Number(item.key.slice(1))) * 60 * 60 * 1000);
      const decided = requestStatus === 'pending' ? null : iso(-(10 - Number(item.key.slice(1))) * 60 * 60 * 1000);
      const method = item.method;

      data.students[hash] = {
        demo: true,
        studentId: item.id,
        name: item.name,
        track: item.track,
        grade: item.track,
        paymentStatus: item.status,
        paymentMethod: method,
        requestId: rid,
        jobId: item.job ? jobId(item.key) : null,
        solveCount: item.solves || 0,
        needsRelogin: Boolean(item.needsRelogin),
        lastError: item.job === 'error' ? 'DEMO: انتهت جلسة الدخول — محتاج إعادة تسجيل.' : null,
        progress: progress(item.chapters[0], item.chapters[1]),
        createdAt: created,
      };

      data.tokens[hash] = hash;
      data.credentials[hash] = {
        demo: true,
        studentId: item.id,
        cookies: {},
        expiresAt: now + day,
      };

      data.requests[rid] = {
        demo: true,
        id: rid,
        studentHash: hash,
        track: item.track,
        grade: item.track,
        reference: `DEMO-INV-${item.key.toUpperCase()}`,
        sender: `@demo_sender_${item.key}`,
        password,
        status: requestStatus,
        paymentMethod: method,
        createdAt: created,
        decidedAt: decided,
        note: 'DEMO — بيانات للتجربة فقط',
        screenshot: ['s4', 's5'].includes(item.key)
          ? { mime: 'image/png', size: image.length, sha256: imageHash }
          : null,
      };
    }

    const jobs = {
      s1: { status: 'done', progress: progress(42, 42), result: 'DEMO: خلصت كل المراحل.' },
      s2: { status: 'running', progress: progress(25, 10), result: null },
      s7: { status: 'error', progress: progress(30, 8), result: null, error: 'DEMO: جلسة QUREO منتهية.' },
    };
    for (const [key, config] of Object.entries(jobs)) {
      const item = STUDENTS.find((entry) => entry.key === key);
      const id = jobId(key);
      data.jobs[id] = {
        demo: true,
        id,
        studentHash: studentHash(key),
        track: item.track,
        status: config.status,
        logs: [
          { at: iso(-2 * 60 * 60 * 1000), message: 'DEMO: بدأ الحل.' },
          { at: iso(-60 * 60 * 1000), message: `DEMO: ${config.status === 'done' ? 'خلصت كل المراحل.' : config.status === 'running' ? 'جاري الحل…' : 'توقّف بسبب جلسة منتهية.'}` },
        ],
        progress: config.progress,
        result: config.result,
        error: config.error || null,
        startedAt: iso(-2 * 60 * 60 * 1000),
        finishedAt: config.status === 'running' ? null : iso(-60 * 60 * 1000),
      };
    }

    for (const code of CODES) {
      const hash = codeHash(code.key);
      const owner = code.student ? studentHash(code.student) : null;
      data.codes[hash] = {
        demo: true,
        id: hash,
        track: code.track,
        status: code.status,
        note: `[DEMO] ${code.note}`,
        createdAt: iso(-(8 - Number(code.key.slice(1))) * day),
        expiresAt: code.status === 'expired' ? now - day : now + (30 - Number(code.key.slice(1))) * day,
        redeemedAt: code.status === 'redeemed' ? iso(-3 * 60 * 60 * 1000) : null,
        studentHash: owner,
      };
    }

    pushAudit(data, 'payment_submitted', 'طلب دفع تجريبي من DEMO-1004', { offset: -9 * 60 * 60 * 1000, studentId: 'DEMO-1004', requestId: requestId('s4') });
    pushAudit(data, 'payment_submitted', 'طلب دفع تجريبي من DEMO-1005', { offset: -8 * 60 * 60 * 1000, studentId: 'DEMO-1005', requestId: requestId('s5') });
    pushAudit(data, 'payment_approved', 'موافقة تجريبية على DEMO-1001', { offset: -7 * 60 * 60 * 1000, studentId: 'DEMO-1001', requestId: requestId('s1') });
    pushAudit(data, 'code_batch_created', 'توليد 5 أكواد تجريبية', { offset: -6 * 60 * 60 * 1000 });
    pushAudit(data, 'code_redeemed', 'تفعيل كود تجريبي', { offset: -3 * 60 * 60 * 1000, studentId: 'DEMO-1002' });
    pushAudit(data, 'admin_direct_solve', 'حل مباشر تجريبي', { offset: -2 * 60 * 60 * 1000, studentId: 'DEMO-1007', requestId: requestId('s7') });
    pushAudit(data, 'payment_rejected', 'رفض تجريبي لـ DEMO-1006', { offset: -60 * 60 * 1000, studentId: 'DEMO-1006', requestId: requestId('s6') });
    pushAudit(data, 'code_deleted', 'حذف كود تجريبي قديم', { offset: -30 * 60 * 1000 });
  });
}

async function clear() {
  await store.update((data) => {
    stripDemo(data);
  });
  await removeDemoBlobs();
}

async function main() {
  if (CLEAR) {
    await clear();
    console.log('تم مسح البيانات التجريبية.');
  } else {
    await seed();
    console.log('تمت إضافة بيانات تجريبية واضحة بالكلمة DEMO.');
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
