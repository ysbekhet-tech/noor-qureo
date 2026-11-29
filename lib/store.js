'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { DATA_DIR, encryptJson, decryptJson } = require('./crypto');

const STORE_PATH = process.env.STORE_PATH
  ? path.resolve(process.env.STORE_PATH)
  : path.join(DATA_DIR, 'store.enc');

function emptyData() {
  return {
    version: 1,
    students: {},
    tokens: {},
    requests: {},
    jobs: {},
    credentials: {},
    answers: {},
    codes: {},
    audit: [],
  };
}

class EncryptedStore {
  constructor(filePath = STORE_PATH) {
    this.filePath = filePath;
    this.writeChain = Promise.resolve();
  }

  async read() {
    try {
      const payload = await fs.readFile(this.filePath);
      const data = await decryptJson(payload);
      return { ...emptyData(), ...data };
    } catch (error) {
      if (error?.code === 'ENOENT') return emptyData();
      throw error;
    }
  }

  async write(data) {
    await fs.mkdir(path.dirname(this.filePath), { recursive: true, mode: 0o700 });
    const payload = await encryptJson(data);
    const temp = `${this.filePath}.${process.pid}.${Date.now()}.tmp`;
    await fs.writeFile(temp, payload, { mode: 0o600 });
    await fs.rename(temp, this.filePath);
  }

  // Serialises read-modify-write so two approvals cannot overwrite each other.
  async update(mutator) {
    const run = async () => {
      const data = await this.read();
      const result = await mutator(data);
      await this.write(data);
      return result;
    };
    const next = this.writeChain.then(run, run);
    this.writeChain = next.catch(() => {});
    return next;
  }
}

module.exports = { EncryptedStore, STORE_PATH, emptyData };
