'use strict';

// Wipes the encrypted datastore and every stored screenshot.
// This is meant for a clean launch only. It never touches the admin config.
// Run: npm run reset:store -- --yes

const fs = require('node:fs/promises');
const path = require('node:path');
const { DATA_DIR } = require('../lib/crypto');
const { EncryptedStore, emptyData } = require('../lib/store');

if (!process.argv.includes('--yes')) {
  console.error('قفل أمان: اكتب  npm run reset:store -- --yes  عشان تمسح كل البيانات.');
  process.exit(1);
}

async function main() {
  const store = new EncryptedStore();
  await store.update((data) => {
    for (const key of Object.keys(data)) delete data[key];
    Object.assign(data, emptyData());
  });

  const blobs = path.join(DATA_DIR, 'blobs');
  const files = await fs.readdir(blobs).catch(() => []);
  await Promise.all(files.map((name) => fs.unlink(path.join(blobs, name)).catch(() => {})));

  console.log('تم تفريغ قاعدة البيانات وحذف كل الصور المخزنة.');
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
