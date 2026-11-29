'use strict';

const { hashPassword } = require('../lib/crypto');

const password = process.argv[2] || process.env.ADMIN_PASSWORD;
if (!password) {
  console.error('الاستخدام: node tools/hash-password.js "كلمة-سر-قوية"');
  process.exit(1);
}

console.log('ADMIN_PASSWORD_HASH=' + hashPassword(password));
console.error('انسخ القيمة دي في متغيرات البيئة ومسح كلمة السر من تاريخ الأوامر.');
