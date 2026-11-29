'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const { Readable } = require('node:stream');

process.env.DATA_ENCRYPTION_KEY = crypto.randomBytes(32).toString('base64');
process.env.STORE_PATH = path.join(__dirname, '..', 'data', 'flow-test-store.enc');
fs.rmSync(process.env.STORE_PATH, { force: true });
fs.rmSync(path.join(__dirname, '..', 'data', 'blobs', 'flow-request-1.enc'), { force: true });
process.env.ADMIN_PATH = '/test-admin-path';
process.env.ADMIN_PASSWORD_HASH = '';
process.env.PORT = '0';

const { hashPassword, encryptToFile, DATA_DIR } = require('../lib/crypto');
const { EncryptedStore } = require('../lib/store');
const { readMultipart, field, uploadedImage } = require('../lib/multipart');

process.env.ADMIN_PASSWORD_HASH = hashPassword('flow-test-password');

const { server, start, qureoLogin } = require('../server');

const PNG = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
]);

test('multipart parser reads fields and validates image', async () => {
  const boundary = '----flowtest';
  const chunks = [];
  const pushField = (name, value) => chunks.push(Buffer.from(
    `--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`,
  ));
  pushField('grade', 'grade1');
  pushField('studentId', '12345');
  chunks.push(Buffer.from(
    `--${boundary}\r\nContent-Disposition: form-data; name="screenshot"; filename="transfer.png"\r\n` +
    `Content-Type: image/png\r\n\r\n`,
  ));
  chunks.push(PNG);
  chunks.push(Buffer.from(`\r\n--${boundary}--\r\n`));

  const request = Readable.from(chunks);
  request.headers = { 'content-type': `multipart/form-data; boundary=${boundary}` };

  const parts = await readMultipart(request);
  assert.equal(field(parts, 'grade'), 'grade1');
  assert.equal(field(parts, 'studentId'), '12345');
  assert.deepEqual(uploadedImage(parts).content, PNG);
});

test('admin can view then reject a payment; screenshot is deleted immediately', async (t) => {
  await start();
  const port = server.address().port;
  const base = `http://127.0.0.1:${port}`;
  const adminPath = '/test-admin-path';

  t.after(() => new Promise((resolve) => server.close(resolve)));

  const unauth = await fetch(`${base}${adminPath}/api/direct-solve`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: base },
    body: JSON.stringify({ studentId: '1', password: 'x' }),
  });
  assert.equal(unauth.status, 401);

  const codesUnauth = await fetch(`${base}${adminPath}/api/codes`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: base },
    body: JSON.stringify({ track: 'grade1_js', count: 1, days: 7 }),
  });
  assert.equal(codesUnauth.status, 401);

  const badCode = await fetch(`${base}/api/redeem`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: base },
    body: JSON.stringify({ code: 'NOOR-AAAA-AAAA-AAAA', studentId: '1', password: 'x' }),
  });
  assert.equal(badCode.status, 400);

  const store = new EncryptedStore();
  const requestId = 'flow-request-1';
  const studentHash = 'flow-student-hash';
  const blob = path.join(DATA_DIR, 'blobs', `${requestId}.enc`);

  await store.update((data) => {
    data.students[studentHash] = {
      studentId: '999',
      name: 'Test',
      grade: 'grade1',
      paymentStatus: 'pending',
      requestId,
      jobId: null,
      solveCount: 0,
    };
    data.requests[requestId] = {
      id: requestId,
      studentHash,
      grade: 'grade1',
      reference: 'REF-1',
      status: 'pending',
      createdAt: new Date().toISOString(),
      decidedAt: null,
      note: '',
      screenshot: { mime: 'image/png', size: PNG.length, sha256: 'x' },
    };
  });
  await encryptToFile(blob, PNG);

  const login = await fetch(`${base}${adminPath}/api/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: base },
    body: JSON.stringify({ password: 'flow-test-password' }),
  });
  assert.equal(login.status, 200);
  const cookie = login.headers.getSetCookie()[0].split(';')[0];

  const image = await fetch(`${base}${adminPath}/api/image?id=${requestId}`, {
    headers: { cookie },
  });
  assert.equal(image.status, 200);
  assert.deepEqual(Buffer.from(await image.arrayBuffer()), PNG);

  const generated = await fetch(`${base}${adminPath}/api/codes`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: base, cookie },
    body: JSON.stringify({ track: 'grade1_js', count: 2, days: 7, note: 'flow test' }),
  });
  assert.equal(generated.status, 200);
  const generatedData = await generated.json();
  assert.equal(generatedData.codes.length, 2);
  const afterCodes = await store.read();
  assert.equal(Object.keys(afterCodes.codes || {}).length, 2);
  assert.ok(!JSON.stringify(afterCodes).includes(generatedData.codes[0]));

  await store.update((data) => {
    const hash = 'a'.repeat(64);
    data.codes[hash] = {
      id: hash,
      track: 'grade1_js',
      status: 'reserved',
      note: '',
      createdAt: new Date().toISOString(),
      expiresAt: Date.now() + 60000,
      redeemedAt: null,
      studentHash,
    };
  });
  const codesList = await fetch(`${base}${adminPath}/api/codes`, { headers: { cookie } });
  const codesListData = await codesList.json();
  assert.ok(codesListData.items.some((item) => item.status === 'reserved' && item.redeemedBy === '999'));

  const decide = await fetch(`${base}${adminPath}/api/decide`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: base, cookie },
    body: JSON.stringify({ id: requestId, decision: 'reject', note: 'صورة غير واضحة' }),
  });
  assert.equal(decide.status, 200);

  await assert.rejects(() => fsp.stat(blob), (error) => error.code === 'ENOENT');

  const data = await store.read();
  assert.equal(data.requests[requestId].status, 'rejected');
  assert.equal(data.students[studentHash].paymentStatus, 'rejected');
  assert.equal(data.requests[requestId].screenshot, undefined);
});

function fakeQureoUnauthorized() {
  return {
    status: 401,
    ok: false,
    headers: { getSetCookie: () => [], get: () => null },
    text: async () => '{"message":"password_mismatch"}',
  };
}

test('wrong QUREO credentials become a clear 401 error', async () => {
  const originalFetch = global.fetch;
  global.fetch = async () => fakeQureoUnauthorized();
  try {
    await assert.rejects(
      () => qureoLogin('wrong-user', 'wrong-password'),
      (error) => error.status === 401
        && error.code === 'INVALID_CREDENTIALS'
        && /كود التلميذ أو الباسورد غلط/.test(error.message),
    );
  } finally {
    global.fetch = originalFetch;
  }
});

test('QUREO IP block becomes a clear 502 error', async () => {
  const originalFetch = global.fetch;
  global.fetch = async () => ({
    status: 403,
    ok: false,
    headers: { getSetCookie: () => [], get: () => null },
    text: async () => '<HTML><TITLE>ERROR</TITLE><BODY>Forbidden</BODY></HTML>',
  });
  try {
    await assert.rejects(
      () => qureoLogin('any-user', 'any-password'),
      (error) => error.status === 502
        && error.code === 'QUREO_BLOCKED'
        && /QUREO بيمنع الدخول/.test(error.message),
    );
  } finally {
    global.fetch = originalFetch;
  }
});

test('wrong credentials return 401 and store nothing', async (t) => {
  await start();
  const port = server.address().port;
  const base = `http://127.0.0.1:${port}`;
  t.after(() => new Promise((resolve) => server.close(resolve)));

  const store = new EncryptedStore();
  const before = await store.read();
  const blobsDir = path.join(DATA_DIR, 'blobs');
  const blobsBefore = fs.existsSync(blobsDir) ? fs.readdirSync(blobsDir).sort() : [];

  const originalFetch = global.fetch;
  global.fetch = (url, options) => (
    String(url).includes('me-tp.qureo.education')
      ? Promise.resolve(fakeQureoUnauthorized())
      : originalFetch(url, options)
  );

  try {
    const boundary = '----wrongcreds';
    const chunks = [];
    const pushField = (name, value) => chunks.push(Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`,
    ));
    pushField('track', 'grade1_js');
    pushField('studentId', 'wrong-user');
    pushField('password', 'wrong-password');
    pushField('sender', '@tester');
    pushField('reference', 'REF-WRONG');
    chunks.push(Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="screenshot"; filename="transfer.png"\r\n` +
      `Content-Type: image/png\r\n\r\n`,
    ));
    chunks.push(PNG);
    chunks.push(Buffer.from(`\r\n--${boundary}--\r\n`));

    const response = await fetch(`${base}/api/request`, {
      method: 'POST',
      headers: {
        'content-type': `multipart/form-data; boundary=${boundary}`,
        origin: base,
      },
      body: Buffer.concat(chunks),
    });
    assert.equal(response.status, 401);
    const body = await response.json();
    assert.match(body.error, /كود التلميذ أو الباسورد غلط\. تأكد منهم وحاول تاني\./);

    const after = await store.read();
    assert.equal(Object.keys(after.requests).length, Object.keys(before.requests).length);
    assert.equal(Object.keys(after.students).length, Object.keys(before.students).length);
    assert.equal(Object.keys(after.credentials).length, Object.keys(before.credentials).length);
    const blobsAfter = fs.existsSync(blobsDir) ? fs.readdirSync(blobsDir).sort() : [];
    assert.deepEqual(blobsAfter, blobsBefore);
  } finally {
    global.fetch = originalFetch;
  }
});

test('admin cannot approve when the stored QUREO credentials are wrong', async (t) => {
  await start();
  const port = server.address().port;
  const base = `http://127.0.0.1:${port}`;
  const adminPath = '/test-admin-path';
  t.after(() => new Promise((resolve) => server.close(resolve)));

  const store = new EncryptedStore();
  const requestId = 'flow-approve-wrong';
  const studentHash = 'flow-approve-wrong-hash';
  const blob = path.join(DATA_DIR, 'blobs', `${requestId}.enc`);

  await store.update((data) => {
    data.students[studentHash] = {
      studentId: 'wrong-user',
      name: 'Wrong User',
      track: 'grade1_js',
      grade: 'grade1_js',
      paymentStatus: 'pending',
      requestId,
      jobId: null,
      solveCount: 0,
    };
    data.requests[requestId] = {
      id: requestId,
      studentHash,
      track: 'grade1_js',
      grade: 'grade1_js',
      reference: '',
      sender: '@tester',
      password: 'wrong-password',
      status: 'pending',
      createdAt: new Date().toISOString(),
      decidedAt: null,
      note: '',
      screenshot: { mime: 'image/png', size: PNG.length, sha256: 'x' },
    };
  });
  await encryptToFile(blob, PNG);

  const login = await fetch(`${base}${adminPath}/api/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: base },
    body: JSON.stringify({ password: 'flow-test-password' }),
  });
  assert.equal(login.status, 200);
  const cookie = login.headers.getSetCookie()[0].split(';')[0];

  const originalFetch = global.fetch;
  global.fetch = (url, options) => (
    String(url).includes('me-tp.qureo.education')
      ? Promise.resolve(fakeQureoUnauthorized())
      : originalFetch(url, options)
  );

  try {
    const response = await fetch(`${base}${adminPath}/api/decide`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: base, cookie },
      body: JSON.stringify({ id: requestId, decision: 'approve', note: '' }),
    });
    assert.equal(response.status, 401);
    const body = await response.json();
    assert.match(body.error, /ما تعتمدش الدفع/);

    const data = await store.read();
    assert.equal(data.requests[requestId].status, 'pending');
    assert.equal(data.students[studentHash].paymentStatus, 'pending');
    assert.ok(data.requests[requestId].screenshot);
    assert.ok(fs.existsSync(blob));
  } finally {
    global.fetch = originalFetch;
    await store.update((data) => {
      delete data.requests[requestId];
      delete data.students[studentHash];
    });
    await fsp.rm(blob, { force: true });
  }
});
