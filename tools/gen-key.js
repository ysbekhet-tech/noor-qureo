'use strict';

const crypto = require('node:crypto');

const key = crypto.randomBytes(32).toString('base64');
console.log('DATA_ENCRYPTION_KEY=' + key);
console.error('احفظ المفتاح في مكان آمن خارج الكود والريبو. لو ضاع، الإجابات والصور المشفرة مش هتفتح.');
