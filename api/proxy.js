
// api/proxy.js
const crypto = require('crypto');

const UPSTREAM_BASE = 'https://civicswallah.nextmate.workers.dev';
const FALLBACK_BASE = 'https://trms-ec381a811f48.herokuapp.com';
const UPSTREAM_TOKEN =
  process.env.UPSTREAM_TOKEN ||
  'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.e30.t-IDcSemACt8x4iTMCda8Yhe3iZaWbvV5XKSTbuAn0M';

const XOR_KEY = new TextEncoder().encode('ns-v4-shield-9f2a');
const D_KEY = [95, 58, 140, 30, 123, 77, 146, 110];

const HEADERS = {
  Accept: 'application/json, text/plain, */*',
  Authorization: `Bearer ${UPSTREAM_TOKEN}`,
  token: UPSTREAM_TOKEN,
  'client-type': 'WEB',
  client_type: 'WEB',
  'client-version': '1.0.0',
  'X-Shield-Encode': '1',
};

const rid = () => 'client_' + Math.random().toString(36).slice(2, 12);

function encodePath(path) {
  const t = new TextEncoder().encode(JSON.stringify({ path }));
  const n = new Uint8Array(t.length);
  for (let i = 0; i < t.length; i++) n[i] = t[i] ^ XOR_KEY[i % XOR_KEY.length];
  let r = '';
  for (let i = 0; i < n.length; i++) r += String.fromCharCode(n[i]);
  return Buffer.from(r, 'binary')
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

function decryptQ(obj) {
  if (!obj || typeof obj.payload !== 'string') return obj;
  try {
    const bytes = Uint8Array.from(Buffer.from(obj.payload.replace(/-/g, '+').replace(/_/g, '/'), 'base64'));
    try {
      return JSON.parse(new TextDecoder().decode(bytes));
    } catch {}
    const dec = new Uint8Array(bytes.length);
    for (let i = 0; i < bytes.length; i++) dec[i] = bytes[i] ^ XOR_KEY[i % XOR_KEY.length];
    return JSON.parse(new TextDecoder().decode(dec));
  } catch {
    return obj;
  }
}

function encodeD(obj) {
  const t = new TextEncoder().encode(JSON.stringify(obj));
  const nonce = crypto.randomBytes(4);
  const r = new Uint8Array(5 + t.length);
  r[0] = 167;
  r[1] = nonce[0];
  r[2] = nonce[1];
  r[3] = nonce[2];
  r[4] = nonce[3];
  for (let i = 0; i < t.length; i++) {
    r[5 + i] = t[i] ^ D_KEY[(i + nonce[i & 3]) & 7] ^ nonce[(i + 1) & 3] ^ ((i * 13) & 255);
  }
  return Buffer.from(r)
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

function decodeD(enc) {
  const t = (enc || '').trim();
  if (!t) return '';
  if (t.length % 2 === 0 && /^[0-9a-f]+$/i.test(t)) {
    const bytes = Buffer.from(t, 'hex');
    const out = new Uint8Array(bytes.length);
    for (let i = 0; i < bytes.length; i++) out[i] = bytes[i] ^ D_KEY[i % D_KEY.length];
    return new TextDecoder().decode(out);
  }
  const b64 = t.replace(/-/g, '+').replace(/_/g, '/');
  const pad = b64.length % 4 === 0 ? '' : '='.repeat(4 - (b64.length % 4));
  const n = Buffer.from(b64 + pad, 'base64');
  if (n.length >= 5 && n[0] === 167) {
    const nonce = [n[1], n[2], n[3], n[4]];
    const out = new Uint8Array(n.length - 5);
    for (let i = 0; i < out.length; i++) {
      out[i] = n[5 + i] ^ D_KEY[(i + nonce[i & 3]) & 7] ^ nonce[(i + 1) & 3] ^ ((i * 13) & 255);
    }
    return new TextDecoder().decode(out);
  }
  const out = new Uint8Array(n.length);
  for (let i = 0; i < n.length; i++) out[i] = n[i] ^ D_KEY[i % D_KEY.length];
  return new TextDecoder().decode(out);
}

async function upstreamQ(path) {
  let err;
  for (const base of [UPSTREAM_BASE, FALLBACK_BASE]) {
    try {
      const res = await fetch(`${base}/api/q?t=${encodeURIComponent(encodePath(path))}`, {
        headers: { ...HEADERS, randomId: rid() },
        signal: AbortSignal.timeout(20000),
      });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      return decryptQ(await res.json());
    } catch (e) {
      err = e;
    }
  }
  throw err;
}

async function upstreamD(payload) {
  let err;
  const body = JSON.stringify({ p: encodeD(payload), t: Date.now().toString(36) });
  for (const base of [UPSTREAM_BASE, FALLBACK_BASE]) {
    try {
      const res = await fetch(`${base}/api/d`, {
        method: 'POST',
        headers: { ...HEADERS, 'Content-Type': 'application/json', randomId: rid() },
        body,
        signal: AbortSignal.timeout(20000),
      });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const j = await res.json();
      const raw = j.d || j.data;
      if (!raw) throw new Error('no data');
      return JSON.parse(decodeD(raw));
    } catch (e) {
      err = e;
    }
  }
  throw err;
}

module.exports = async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  const q = req.query || {};
  const op = (q.op || '').toLowerCase();

  try {
    if (!op || op === 'health') {
      return res.json({ ok: true, ops: ['batches', 'batch', 'lectures', 'dpps', 'stream'] });
    }

    if (op === 'batches') {
      const data = await upstreamD({
        op: 'batches_query',
        page: Math.max(1, parseInt(q.page) || 1),
        limit: Math.min(100, Math.max(1, parseInt(q.limit) || 24)),
        exam: q.exam || 'all',
        cls: q.cls || 'all',
        q: q.q || '',
      });
      return res.json({
        total: data.total,
        page: data.page,
        limit: data.limit,
        items: (data.items || []).map((b) => ({
          id: b.batch_id,
          name: b.name,
          exam: b.exam,
          class: b.class,
          language: b.language,
          amount: b.amount,
          photo: b.photo,
        })),
      });
    }

    if (op === 'batch') {
      if (!/^[a-f0-9]{24}$/.test(q.id || '')) return res.status(400).json({ error: 'invalid id' });
      const data = await upstreamQ(`/v3/batches/${q.id}/details`);
      return res.json({
        id: data._id,
        name: data.batchName,
        subjects: (data.subjects || []).map((s) => ({ id: s._id, name: s.subject, slug: s.slug })),
      });
    }

    if (op === 'lectures') {
      if (!/^[a-f0-9]{24}$/.test(q.batchId || '') || !/^[a-f0-9]{24}$/.test(q.subjectId || '')) {
        return res.status(400).json({ error: 'batchId and subjectId required' });
      }
      const skip = Math.max(0, parseInt(q.skip) || 0);
      const limit = Math.min(100, Math.max(1, parseInt(q.limit) || 30));
      const data = await upstreamQ(
        `/batch-service/v3/batch-subject-schedules/${q.batchId}/subject/${q.subjectId}/contents?skip=${skip}&limit=${limit}`
      );
      const arr = Array.isArray(data) ? data : data.items || [];
      return res.json(
        arr.map((l) => ({
          id: l._id,
          topic: l.topic || l.title,
          date: l.date,
          duration: l.videoDetails?.duration,
          image: l.videoDetails?.image,
          isFree: !!l.isFree,
          videoId: l.videoDetails?._id || null,
        }))
      );
    }

    if (op === 'dpps') {
      if (!/^[a-f0-9]{24}$/.test(q.batchId || '') || !/^[a-f0-9]{24}$/.test(q.subjectId || '')) {
        return res.status(400).json({ error: 'batchId and subjectId required' });
      }
      const page = Math.max(1, parseInt(q.page) || 1);
      const limit = Math.min(100, Math.max(1, parseInt(q.limit) || 20));
      const data = await upstreamQ(
        `/v3/test-service/tests/new-dpp-list?page=${page}&batchId=${q.batchId}&batchSubjectId=${q.subjectId}&dppType=ALL&limit=${limit}`
      );
      const arr = Array.isArray(data) ? data : data.items || [];
      return res.json(
        arr.map((d) => ({
          id: d._id,
          date: d.date,
          isFree: !!d.isFree,
          title: d.exerciseIds?.[0]?.title,
          exerciseId: d.exerciseIds?.[0]?.content?.[0]?.exerciseId,
        }))
      );
    }

    if (op === 'stream') {
      if (!q.videoId || !q.topicId) return res.status(400).json({ error: 'videoId and topicId required' });
      const params = new URLSearchParams({ videoId: q.videoId, topicId: q.topicId, fresh: '1' });
      if (q.batchId) params.set('batchId', q.batchId);
      if (q.subjectId) params.set('subjectId', q.subjectId);
      const r = await fetch(`${UPSTREAM_BASE}/api/stream-url?${params}`, {
        headers: { ...HEADERS, randomId: rid() },
        signal: AbortSignal.timeout(15000),
      });
      const data = await r.json();
      if (data.success && data.data?.hlsUrl) {
        return res.json({ success: true, streamUrl: UPSTREAM_BASE + data.data.hlsUrl, isHls: true });
      }
      return res.json(data);
    }

    return res.status(400).json({ error: 'unknown op' });
  } catch (e) {
    return res.status(500).json({ error: e.message });
  }
};
