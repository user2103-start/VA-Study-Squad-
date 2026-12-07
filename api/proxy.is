// api/proxy.js
// Usage:
//   GET /api/proxy?op=batches&page=1&limit=24
//   GET /api/proxy?op=batch&id=65d862392b1da90018ad8f3b
//   GET /api/proxy?op=lectures&batchId=...&subjectId=...
//   GET /api/proxy?op=dpps&batchId=...&subjectId=...
//   GET /api/proxy?op=stream&videoId=...&topicId=...
//   GET /api/proxy?op=raw&path=/v3/batches/.../details

const crypto = require('crypto');

const UPSTREAM_BASE = 'https://civicswallah.nextmate.workers.dev';
const FALLBACK_BASE = 'https://trms-ec381a811f48.herokuapp.com';
const UPSTREAM_TOKEN =
  process.env.UPSTREAM_TOKEN ||
  'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.e30.t-IDcSemACt8x4iTMCda8Yhe3iZaWbvV5XKSTbuAn0M';

// Comma separated: "abc123,def456"
const PARTNER_KEYS = new Set(
  (process.env.PARTNER_KEYS || '')
    .split(',')
    .map((k) => k.trim())
    .filter(Boolean)
);

const RATE_LIMIT = parseInt(process.env.RATE_LIMIT_PER_MIN || '60', 10);
const rateStore = new Map();

// ---------- crypto ----------
const XOR_KEY = new TextEncoder().encode('ns-v4-shield-9f2a');
const D_KEY = [95, 58, 140, 30, 123, 77, 146, 110];

function encodePath(path) {
  const t = new TextEncoder().encode(JSON.stringify({ path }));
  const n = new Uint8Array(t.length);
  for (let i = 0; i < t.length; i++) n[i] = t[i] ^ XOR_KEY[i % XOR_KEY.length];
  let r = '';
  for (let i = 0; i < n.length; i++) r += String.fromCharCode(n[i]);
  return Buffer.from(r, 'binary').toString('base64')
    .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function decryptQ(obj) {
  if (!obj || typeof obj.payload !== 'string') return obj;
  try {
    const b64 = obj.payload.replace(/-/g, '+').replace(/_/g, '/');
    const bytes = Uint8Array.from(Buffer.from(b64, 'base64'));
    try { return JSON.parse(new TextDecoder().decode(bytes)); } catch {}
    const dec = new Uint8Array(bytes.length);
    for (let i = 0; i < bytes.length; i++) dec[i] = bytes[i] ^ XOR_KEY[i % XOR_KEY.length];
    return JSON.parse(new TextDecoder().decode(dec));
  } catch { return obj; }
}

function encodeD(obj) {
  const t = new TextEncoder().encode(JSON.stringify(obj));
  const nonce = crypto.randomBytes(4);
  const r = new Uint8Array(5 + t.length);
  r[0] = 167; r[1] = nonce[0]; r[2] = nonce[1]; r[3] = nonce[2]; r[4] = nonce[3];
  for (let i = 0; i < t.length; i++) {
    r[5 + i] = t[i] ^ D_KEY[(i + nonce[i & 3]) & 7] ^ nonce[(i + 1) & 3] ^ ((i * 13) & 255);
  }
  return Buffer.from(r).toString('base64')
    .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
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

// ---------- upstream ----------
const COMMON_HEADERS = {
  'Accept': 'application/json, text/plain, */*',
  'Authorization': `Bearer ${UPSTREAM_TOKEN}`,
  'token': UPSTREAM_TOKEN,
  'client-type': 'WEB',
  'client_type': 'WEB',
  'client-version': '1.0.0',
  'X-Shield-Encode': '1',
};

function rid() {
  return 'client_' + Math.random().toString(36).slice(2, 12);
}

async function upstreamQ(path, timeout = 20000) {
  const token = encodePath(path);
  let lastErr;
  for (const base of [UPSTREAM_BASE, FALLBACK_BASE]) {
    try {
      const u = base + '/api/q?t=' + encodeURIComponent(token);
      const res = await fetch(u, {
        headers: { ...COMMON_HEADERS, randomId: rid() },
        signal: AbortSignal.timeout(timeout),
      });
      if (!res.ok) { lastErr = new Error('HTTP ' + res.status); continue; }
      return decryptQ(await res.json());
    } catch (e) { lastErr = e; }
  }
  throw lastErr || new Error('upstreamQ failed');
}

async function upstreamD(payload, timeout = 20000) {
  const body = JSON.stringify({ p: encodeD(payload), t: Date.now().toString(36) });
  let lastErr;
  for (const base of [UPSTREAM_BASE, FALLBACK_BASE]) {
    try {
      const res = await fetch(base + '/api/d', {
        method: 'POST',
        headers: { ...COMMON_HEADERS, 'Content-Type': 'application/json', randomId: rid() },
        body,
        signal: AbortSignal.timeout(timeout),
      });
      if (!res.ok) { lastErr = new Error('HTTP ' + res.status); continue; }
      const j = await res.json();
      const d = j.d || j.data;
      if (!d) { lastErr = new Error('no data field'); continue; }
      return JSON.parse(decodeD(d));
    } catch (e) { lastErr = e; }
  }
  throw lastErr || new Error('upstreamD failed');
}

async function upstreamStream(params, timeout = 15000) {
  const qs = new URLSearchParams(params).toString();
  const res = await fetch(UPSTREAM_BASE + '/api/stream-url?' + qs, {
    headers: { ...COMMON_HEADERS, randomId: rid() },
    signal: AbortSignal.timeout(timeout),
  });
  if (!res.ok) throw new Error('stream HTTP ' + res.status);
  return res.json();
}

// ---------- auth + rate limit ----------
function auth(req, query) {
  const key = req.headers['x-api-key'] || query.key;
  // Agar PARTNER_KEYS set nahi hai, toh public mode (with warning)
  if (PARTNER_KEYS.size === 0) return { ok: true, key: 'public', public: true };
  if (!key) return { ok: false, status: 401, error: 'Missing x-api-key' };
  if (!PARTNER_KEYS.has(key)) return { ok: false, status: 403, error: 'Invalid API key' };
  return { ok: true, key };
}

function rateLimit(key) {
  const bucket = key + ':' + Math.floor(Date.now() / 60000);
  const count = (rateStore.get(bucket) || 0) + 1;
  rateStore.set(bucket, count);
  if (rateStore.size > 5000) {
    const cutoff = Math.floor(Date.now() / 60000) - 2;
    for (const k of rateStore.keys()) {
      const b = parseInt(k.split(':').pop(), 10);
      if (b < cutoff) rateStore.delete(k);
    }
  }
  if (count > RATE_LIMIT) return { ok: false, retryAfter: 60 };
  return { ok: true, remaining: RATE_LIMIT - count };
}

// ---------- main handler ----------
module.exports = async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', process.env.ALLOWED_ORIGIN || '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, x-api-key');
  if (req.method === 'OPTIONS') return res.status(204).end();

  const query = req.query || {};
  const op = (query.op || '').toLowerCase();

  // health
  if (op === 'health' || !op) {
    return res.status(200).json({
      ok: true,
      service: 'civics-proxy',
      public_mode: PARTNER_KEYS.size === 0,
      ops: ['batches','batch','subjects','lectures','dpps','stream','raw'],
      time: new Date().toISOString(),
    });
  }

  // auth
  const a = auth(req, query);
  if (!a.ok) return res.status(a.status).json({ error: a.error });

  // rate limit
  const rl = rateLimit(a.key);
  if (!rl.ok) {
    res.setHeader('Retry-After', String(rl.retryAfter));
    return res.status(429).json({ error: 'Rate limit exceeded' });
  }
  res.setHeader('X-RateLimit-Remaining', String(rl.remaining));

  try {
    // ---------- op=batches ----------
    if (op === 'batches') {
      const page = Math.max(1, parseInt(query.page) || 1);
      const limit = Math.min(100, Math.max(1, parseInt(query.limit) || 24));
      const exam = query.exam || 'all';
      const cls = query.cls || 'all';
      const q = query.q || '';
      const data = await upstreamD({ op: 'batches_query', page, limit, exam, cls, q });
      return res.status(200).json({
        total: data.total,
        filteredTotal: data.filteredTotal,
        page: data.page,
        limit: data.limit,
        items: (data.items || []).map((b) => ({
          id: b.batch_id,
          name: b.name,
          byName: b.byName,
          exam: b.exam,
          class: b.class,
          language: b.language,
          amount: b.amount,
          photo: b.photo,
          startDate: b.start_date,
          endDate: b.end_date,
        })),
      });
    }

    // ---------- op=batch ----------
    if (op === 'batch') {
      const id = query.id;
      if (!/^[a-f0-9]{24}$/.test(id || '')) return res.status(400).json({ error: 'id required (24-char hex)' });
      const data = await upstreamQ('/v3/batches/' + id + '/details');
      return res.status(200).json({
        id: data._id,
        name: data.batchName,
        byName: data.byName,
        exam: data.exam,
        class: data.class,
        language: data.language,
        description: data.description,
        previewImage: data.config?.previewImageUrl,
        subjects: (data.subjects || []).map((s) => ({
          id: s._id,
          name: s.subject,
          slug: s.slug,
        })),
        config: {
          isPremium: data.config?.isPremium,
          enableDpp: data.config?.enableDpp,
          enableNotes: data.config?.enableNotes,
        },
      });
    }

    // ---------- op=subjects ----------
    if (op === 'subjects') {
      const id = query.id;
      if (!/^[a-f0-9]{24}$/.test(id || '')) return res.status(400).json({ error: 'id required' });
      const data = await upstreamQ('/v3/batches/' + id + '/details');
      return res.status(200).json(
        (data.subjects || []).map((s) => ({ id: s._id, name: s.subject, slug: s.slug }))
      );
    }

    // ---------- op=lectures ----------
    if (op === 'lectures') {
      const { batchId, subjectId } = query;
      if (!/^[a-f0-9]{24}$/.test(batchId || '') || !/^[a-f0-9]{24}$/.test(subjectId || '')) {
        return res.status(400).json({ error: 'batchId & subjectId required (24-char hex)' });
      }
      const skip = Math.max(0, parseInt(query.skip) || 0);
      const limit = Math.min(100, Math.max(1, parseInt(query.limit) || 30));
      const data = await upstreamQ(
        `/batch-service/v3/batch-subject-schedules/${batchId}/subject/${subjectId}/contents?skip=${skip}&limit=${limit}`
      );
      const arr = Array.isArray(data) ? data : data.items || [];
      return res.status(200).json(
        arr.map((l) => ({
          id: l._id,
          topic: l.topic || l.title,
          date: l.date,
          duration: l.videoDetails?.duration,
          image: l.videoDetails?.image,
          isFree: !!l.isFree,
          isLocked: !!l.isLocked,
          status: l.status,
          lectureType: l.lectureType,
          videoId: l.videoDetails?._id || null,
        }))
      );
    }

    // ---------- op=dpps ----------
    if (op === 'dpps') {
      const { batchId, subjectId } = query;
      if (!/^[a-f0-9]{24}$/.test(batchId || '') || !/^[a-f0-9]{24}$/.test(subjectId || '')) {
        return res.status(400).json({ error: 'batchId & subjectId required' });
      }
      const page = Math.max(1, parseInt(query.page) || 1);
      const limit = Math.min(100, Math.max(1, parseInt(query.limit) || 20));
      const data = await upstreamQ(
        `/v3/test-service/tests/new-dpp-list?page=${page}&batchId=${batchId}&batchSubjectId=${subjectId}&dppType=ALL&limit=${limit}`
      );
      const arr = Array.isArray(data) ? data : data.items || [];
      return res.status(200).json(
        arr.map((d) => ({
          id: d._id,
          status: d.status,
          date: d.date,
          isFree: !!d.isFree,
          title: d.exerciseIds?.[0]?.title,
          exerciseId: d.exerciseIds?.[0]?.content?.[0]?.exerciseId,
          totalQuestions: d.exerciseIds?.[0]?.content?.[0]?.exerciseDetails?.totalQuestions,
          totalMarks: d.exerciseIds?.[0]?.content?.[0]?.exerciseDetails?.totalMarks,
        }))
      );
    }

    // ---------- op=stream ----------
    if (op === 'stream') {
      const { videoId, topicId, batchId, subjectId } = query;
      if (!videoId || !topicId) return res.status(400).json({ error: 'videoId & topicId required' });
      const params = { videoId, topicId, fresh: '1' };
      if (batchId) params.batchId = batchId;
      if (subjectId) params.subjectId = subjectId;
      const data = await upstreamStream(params);
      if (data.success && data.data?.hlsUrl) {
        return res.status(200).json({
          success: true,
          streamUrl: UPSTREAM_BASE + data.data.hlsUrl,
          isHls: true,
        });
      }
      return res.status(200).json(data);
    }

    // ---------- op=raw (advanced) ----------
    if (op === 'raw') {
      const p = query.path;
      if (!p || !p.startsWith('/')) return res.status(400).json({ error: 'path required (must start with /)' });
      const data = await upstreamQ(p);
      return res.status(200).json(data);
    }

    return res.status(400).json({
      error: 'Unknown op',
      ops: ['batches','batch','subjects','lectures','dpps','stream','raw','health'],
    });
  } catch (e) {
    console.error('[proxy]', e);
    return res.status(500).json({ error: 'Internal error', message: e.message });
  }
};
