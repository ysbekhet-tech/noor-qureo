'use strict';

const MAX_UPLOAD = 6 * 1024 * 1024;

const IMAGE_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);

function looksLikeImage(buffer) {
  if (buffer.length < 12) return false;
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return true;
  if (buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return true;
  if (buffer.subarray(0, 4).toString('ascii') === 'RIFF' && buffer.subarray(8, 12).toString('ascii') === 'WEBP') return true;
  return false;
}

async function readMultipart(request, limit = MAX_UPLOAD) {
  const contentType = String(request.headers['content-type'] || '');
  const match = /boundary=(?:"([^"]+)"|([^;]+))/i.exec(contentType);
  if (!match) throw new Error('صيغة رفع الصورة غير صالحة.');
  const boundary = (match[1] || match[2]).trim();
  if (!boundary) throw new Error('صيغة رفع الصورة غير صالحة.');

  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > limit) throw new Error('الصورة كبيرة جدًا. الحد الأقصى 6 ميجابايت.');
    chunks.push(chunk);
  }
  const body = Buffer.concat(chunks);
  const delimiter = Buffer.from(`--${boundary}`);
  const parts = [];

  let cursor = body.indexOf(delimiter);
  if (cursor < 0) throw new Error('الصورة غير مكتملة.');

  while (cursor >= 0) {
    cursor += delimiter.length;
    if (body.subarray(cursor, cursor + 2).toString('ascii') === '--') break;
    if (body.subarray(cursor, cursor + 2).toString('ascii') === '\r\n') cursor += 2;

    const next = body.indexOf(delimiter, cursor);
    if (next < 0) break;

    let part = body.subarray(cursor, next);
    if (part.length >= 2 && part.subarray(part.length - 2).toString('ascii') === '\r\n') {
      part = part.subarray(0, part.length - 2);
    }

    const headerEnd = part.indexOf(Buffer.from('\r\n\r\n'));
    if (headerEnd >= 0) {
      const headerText = part.subarray(0, headerEnd).toString('utf8');
      const content = part.subarray(headerEnd + 4);
      const disposition = /content-disposition:[^\r\n]*?name="([^"]+)"(?:;\s*filename="([^"]*)")?/i.exec(headerText);
      const mime = /content-type:\s*([^\r\n]+)/i.exec(headerText)?.[1]?.trim()?.toLowerCase();
      if (disposition) {
        parts.push({
          name: disposition[1],
          filename: disposition[2] || null,
          mime: mime || null,
          content,
        });
      }
    }
    cursor = next;
  }

  return parts;
}

function field(parts, name) {
  const part = parts.find((item) => item.name === name && !item.filename);
  return part ? part.content.toString('utf8').trim() : '';
}

function uploadedImage(parts, name = 'screenshot') {
  const part = parts.find((item) => item.name === name && item.filename);
  if (!part || !part.content.length) throw new Error('ارفع صورة عملية التحويل.');
  if (!IMAGE_TYPES.has(part.mime || '')) throw new Error('الصورة لازم تكون JPG أو PNG أو WebP.');
  if (part.content.length > MAX_UPLOAD) throw new Error('الصورة كبيرة جدًا. الحد الأقصى 6 ميجابايت.');
  if (!looksLikeImage(part.content)) throw new Error('الملف اللي ارفعته مش صورة صالحة.');
  return part;
}

module.exports = { readMultipart, field, uploadedImage, MAX_UPLOAD, IMAGE_TYPES };
