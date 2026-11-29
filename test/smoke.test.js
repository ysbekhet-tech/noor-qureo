'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

process.env.DATA_ENCRYPTION_KEY = crypto.randomBytes(32).toString('base64');
process.env.STORE_PATH = path.join(__dirname, '..', 'data', 'test-store.enc');
fs.rmSync(process.env.STORE_PATH, { force: true });

const { encryptJson, decryptJson, hashPassword, verifyPassword, safeEqualString } = require('../lib/crypto');
const { EncryptedStore } = require('../lib/store');
const { normaliseProgress, harvestFromResult, fallbackAnswer } = require('../server');

test('encrypted JSON round-trip', async () => {
  const payload = { answers: { 12: { type: 'choice', id: 121 } }, note: 'سرّي' };
  const encrypted = await encryptJson(payload);
  assert.ok(!encrypted.toString('utf8').includes('سرّي'));
  assert.deepEqual(await decryptJson(encrypted), payload);
});

test('password hashing verifies and rejects', () => {
  const hash = hashPassword('كلمة-سر-قوية-123');
  assert.equal(verifyPassword('كلمة-سر-قوية-123', hash), true);
  assert.equal(verifyPassword('wrong', hash), false);
});

test('safe string comparison', () => {
  assert.equal(safeEqualString('abc', 'abc'), true);
  assert.equal(safeEqualString('abc', 'abd'), false);
  assert.equal(safeEqualString('abc', 'abcd'), false);
});

test('encrypted store serialises updates', async () => {
  const store = new EncryptedStore();
  await store.write({ version: 1, students: {}, requests: {}, jobs: {}, credentials: {}, answers: {}, audit: [] });
  await Promise.all([
    store.update((data) => { data.answers['1'] = { a: 1 }; }),
    store.update((data) => { data.answers['2'] = { b: 2 }; }),
  ]);
  const data = await store.read();
  assert.deepEqual(data.answers['1'], { a: 1 });
  assert.deepEqual(data.answers['2'], { b: 2 });
});

test('progress normalisation', () => {
  const result = normaliseProgress([
    { chapter_id: 4, completed_at: '2026-01-01', diamond: 5 },
    { chapter_id: 8, completed_at: null, diamond: 1 },
  ]);
  assert.equal(result.total, 2);
  assert.equal(result.completed, 1);
  assert.equal(result.diamonds, 6);
  assert.equal(result.maxDiamonds, 10);
});

test('harvest maps correct answers only', () => {
  const result = {
    result: {
      choice_results: [{
        question_id: 7,
        choices: [{ id: 70, correct: false }, { id: 71, correct: true }],
      }],
      description_results: [{ question_id: 8, model_answer: 'console.log(1);' }],
    },
  };
  assert.deepEqual(harvestFromResult(result), {
    7: { type: 'choice', id: 71 },
    8: { type: 'description', code: 'console.log(1);' },
  });
  assert.deepEqual(fallbackAnswer({ question: { type: 'choice', id: 7 } }), { type: 'choice', id: 71 });
});
