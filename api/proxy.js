// api/proxy.js — v2 (complete upgrade)
// All ops:
//   health, batches, batch, subjects, tags, lectures, dpps, stream, raw, debug-token
//
// Advanced:
//   op=all&batchId=X&subjectId=Y  → subjects + tags + lectures in one call
//   op=batch-full&batchId=X       → complete batch with tags & lectures

const crypto = require('crypto');

const UPSTREAM_BASE = 'https://civicswallah.nextmate.workers.dev';
const FALLBACK_BASE = 'https://trms-ec381a811f48.herokuapp.com';
const UPSTREAM_TOKEN =
  process.env.UPSTREAM_TOKEN ||
  'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.e30.t-IDcSemACt8x4iTMCda8Yhe3iZaWbvV5XKSTbuAn0M';

const PARTNER_KEYS = new Set(
  (process.env.PARTNER_KEYS || '').split(',').map((k) => k.trim()).filter(Boolean)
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

function decodePath(token) {
  try {
    const b64 = token.replace(/-/g, '+').replace(/_/g, '/');
    const pad = b64.length % 4 === 0 ? '' : '='.repeat(4 - (b64.length % 4));
    const bytes = Uint8Array.from(Buffer.from(b64 + pad, 'base64'));
    const dec = new Uint8Array(bytes.length);
    for (let i = 0; i < bytes.length; i++) dec[i] = bytes[i] ^ XOR_KEY[i % XOR_KEY.length];
    return JSON.parse(new TextDecoder().decode(dec));
  } catch { return null; }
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

// ---------- helpers ----------
const COMMON_HEADERS = {
  'Accept': 'application/json, text/plain, */*',
  'Authorization': 'Bearer ' + UPSTREAM_TOKEN,
  'token': UPSTREAM_TOKEN,
  'client-type': 'WEB',
  'client_type': 'WEB',
  'client-version': '1.0.0',
  'X-Shield-Encode': '1',
};

// Exact site format: client_ + 10 chars + 8 chars
function rid() {
  return 'client_' +
    Math.random().toString(36).substring(2, 12) +
    Math.random().toString(36).substring(2, 10);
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
      if (!d) { lastErr = new Error('no data'); continue; }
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

// Tags — try multiple endpoints (site changes often)
async function fetchTags(batchId, subjectId) {
  const attempts = [
    `/v3/batches/${batchId}/subject/${subjectId}/tags`,
    `/batch-service/v3/batch-subject-schedules/${batchId}/subject/${subjectId}/tags`,
    `/batch-service/v3/batch-subject-tags?batchId=${batchId}&subjectId=${subjectId}`,
    `/v3/batch-subject-tags/${batchId}/${subjectId}`,
    `/v3/subjects/${subjectId}/tags`,
    `/batch-service/v3/subject-tags/${subjectId}`,
    `/v3/batches/${batchId}/details?include=tags`,
  ];
  for (const p of attempts) {
    try {
      const r = await upstreamQ(p, 8000);
      const arr = Array.isArray(r) ? r : (r?.tags || r?.data || r?.items || null);
      if (Array.isArray(arr) && arr.length > 0) {
        return { path: p, tags: arr };
      }
    } catch {}
  }
  return { path: null, tags: [] };
}

// Lectures — with tagId & tag
async function fetchLectures(batchId, subjectId, { tagId, tag, skip = 0, limit = 50 } = {}) {
  let p = `/batch-service/v3/batch-subject-schedules/${batchId}/subject/${subjectId}/contents?skip=${skip}&limit=${limit}&contentType=LECTURES`;
  if (tagId) p += `&tagId=${encodeURIComponent(tagId)}`;
  if (tag) p += `&tag=${encodeURIComponent(tag)}`;
  const data = await upstreamQ(p);
  return Array.isArray(data) ? data : (data?.items || []);
}

function mapLecture(l) {
  return {
    id: l._id,
    topic: l.topic || l.title,
    date: l.date,
    startTime: l.startTime,
    endTime: l.endTime,
    duration: l.videoDetails?.duration,
    image: l.videoDetails?.image,
    isFree: !!l.isFree,
    isLocked: !!l.isLocked,
    status: l.status,
    lectureType: l.lectureType,
    videoId: l.videoDetails?._id || null,
    teachers: (l.teachers || []).map(t => ({
      name: `${t.firstName || ''} ${t.lastName || ''}`.trim(),
      image: t.imageId ? t.imageId.baseUrl + t.imageId.key : null,
    })),
  };
}

function mapTag(t) {
  return {
    id: t._id || t.tagId,
    name: t.name || t.tag || t.title,
    slug: t.slug,
    lectureCount: t.lectureCount,
    displayOrder: t.displayOrder,
    tagId: t._id || t.tagId,
    tag: t.slug || t.tag,
  };
}

function mapSubject(s) {
  return {
    id: s._id,
    name: s.subject,
    slug: s.slug,
    tagCount: s.tagCount || 0,
    lectureCount: s.lectureCount || 0,
    teachers: (s.teacherIds || []).map(t => ({
      name: `${t.firstName || ''} ${t.lastName || ''}`.trim(),
      subject: t.subject,
    })),
  };
}

// ---------- auth + rate limit ----------
function auth(req, query) {
  const key = req.headers['x-api-key'] || query.key;
  if (PARTNER_KEYS.size === 0) return { ok: true, key: 'public' };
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

// ---------- main ----------
module.exports = async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', process.env.ALLOWED_ORIGIN || '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, x-api-key');
  if (req.method === 'OPTIONS') return res.status(204).end();

  // ✅ CRITICAL FIX — parse query manually (Vercel Node.js doesn't auto-parse)
  const url = new URL(req.url, 'http://localhost');
  const query = Object.fromEntries(url.searchParams);
  const op = (query.op || '').toLowerCase();

  console.log('[proxy]', { url: req.url, op, query });

  if (op === 'health' || !op) {
    return res.status(200).json({
      ok: true,
      service: 'civics-proxy-v2',
      public_mode: PARTNER_KEYS.size === 0,
      ops: ['health','batches','batch','subjects','tags','lectures','dpps','stream','raw','debug-token','all','batch-full'],
      time: new Date().toISOString(),
    });
  }

  if (op === 'debug-token') {
    const t = query.t;
    if (!t) return res.status(400).json({ error: 't required' });
    return res.status(200).json({ decoded: decodePath(t) });
  }

  const a = auth(req, query);
  if (!a.ok) return res.status(a.status).json({ error: a.error });

  const rl = rateLimit(a.key);
  if (!rl.ok) {
    res.setHeader('Retry-After', String(rl.retryAfter));
    return res.status(429).json({ error: 'Rate limit exceeded' });
  }
  res.setHeader('X-RateLimit-Remaining', String(rl.remaining));

  try {
    // ============ BATCHES ============
    if (op === 'batches') {
      const page = Math.max(1, parseInt(query.page) || 1);
      const limit = Math.min(100, Math.max(1, parseInt(query.limit) || 24));
      const data = await upstreamD({
        op: 'batches_query', page, limit,
        exam: query.exam || 'all', cls: query.cls || 'all', q: query.q || '',
      });
      return res.status(200).json({
        total: data.total,
        filteredTotal: data.filteredTotal,
        page: data.page,
        limit: data.limit,
        items: (data.items || []).map(b => ({
          id: b.batch_id, name: b.name, byName: b.byName,
          exam: b.exam, class: b.class, language: b.language,
          amount: b.amount, photo: b.photo,
          startDate: b.start_date, endDate: b.end_date,
        })),
      });
    }

    // ============ BATCH DETAIL ============
    if (op === 'batch') {
      const id = query.id;
      if (!/^[a-f0-9]{24}$/.test(id || '')) return res.status(400).json({ error: 'id required' });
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
        subjects: (data.subjects || []).map(mapSubject),
        config: {
          isPremium: data.config?.isPremium,
          enableDpp: data.config?.enableDpp,
          enableNotes: data.config?.enableNotes,
        },
      });
    }

    // ============ SUBJECTS ============
    if (op === 'subjects') {
      const id = query.id;
      if (!/^[a-f0-9]{24}$/.test(id || '')) return res.status(400).json({ error: 'id required' });
      const data = await upstreamQ('/v3/batches/' + id + '/details');
      return res.status(200).json((data.subjects || []).map(mapSubject));
    }

    // ============ TAGS (chapters) ============
    if (op === 'tags') {
      const { batchId, subjectId } = query;
      if (!/^[a-f0-9]{24}$/.test(batchId || '') || !/^[a-f0-9]{24}$/.test(subjectId || '')) {
        return res.status(400).json({ error: 'batchId & subjectId required' });
      }
      const { tags, path } = await fetchTags(batchId, subjectId);
      return res.status(200).json({
        source: path,
        count: tags.length,
        tags: tags.map(mapTag),
      });
    }

    // ============ LECTURES ============
    if (op === 'lectures') {
      const { batchId, subjectId, tagId, tag } = query;
      if (!/^[a-f0-9]{24}$/.test(batchId || '') || !/^[a-f0-9]{24}$/.test(subjectId || '')) {
        return res.status(400).json({ error: 'batchId & subjectId required' });
      }
      const skip = Math.max(0, parseInt(query.skip) || 0);
      const limit = Math.min(100, Math.max(1, parseInt(query.limit) || 50));

      // If tagId/tag not provided, try auto-fetching first tag
      let useTagId = tagId, useTag = tag;
      let tags = [];
      if (!useTagId) {
        const r = await fetchTags(batchId, subjectId);
        tags = r.tags;
        if (tags.length > 0) {
          useTagId = tags[0]._id || tags[0].tagId;
          useTag = tags[0].slug || tags[0].tag;
        }
      }

      const arr = await fetchLectures(batchId, subjectId, {
        tagId: useTagId, tag: useTag, skip, limit,
      });

      return res.status(200).json({
        count: arr.length,
        tagId: useTagId || null,
        tag: useTag || null,
        autoFetchedTags: !tagId,
        tags: tags.map(mapTag),
        lectures: arr.map(mapLecture),
      });
    }

    // ============ DPPS ============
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
      const arr = Array.isArray(data) ? data : (data.items || []);
      return res.status(200).json(arr.map(d => ({
        id: d._id, status: d.status, date: d.date, isFree: !!d.isFree,
        title: d.exerciseIds?.[0]?.title,
        exerciseId: d.exerciseIds?.[0]?.content?.[0]?.exerciseId,
        totalQuestions: d.exerciseIds?.[0]?.content?.[0]?.exerciseDetails?.totalQuestions,
        totalMarks: d.exerciseIds?.[0]?.content?.[0]?.exerciseDetails?.totalMarks,
      })));
    }

    // ============ STREAM ============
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

    // ============ RAW (advanced, fixed) ============
    if (op === 'raw') {
      let p = query.path;
      if (!p) return res.status(400).json({ error: 'path required' });
      if (!p.startsWith('/')) p = '/' + p;
      const data = await upstreamQ(p);
      return res.status(200).json(data);
    }

    // ============ ALL (subjects + tags + lectures in one call) ============
    if (op === 'all') {
      const { batchId, subjectId } = query;
      if (!/^[a-f0-9]{24}$/.test(batchId || '')) return res.status(400).json({ error: 'batchId required' });

      const batch = await upstreamQ('/v3/batches/' + batchId + '/details');
      const subjects = (batch.subjects || []).map(mapSubject);

      let tags = [];
      let lectures = [];
      const subId = subjectId || subjects[0]?.id;
      if (subId) {
        const tagRes = await fetchTags(batchId, subId);
        tags = tagRes.tags.map(mapTag);
        try {
          const firstTag = tagRes.tags[0];
          const arr = await fetchLectures(batchId, subId, {
            tagId: firstTag?._id,
            tag: firstTag?.slug,
            skip: 0, limit: 50,
          });
          lectures = arr.map(mapLecture);
        } catch {}
      }

      return res.status(200).json({
        batch: {
          id: batch._id,
          name: batch.batchName,
          byName: batch.byName,
          exam: batch.exam,
          class: batch.class,
          language: batch.language,
        },
        subjects,
        currentSubjectId: subId,
        tags,
        lectures,
      });
    }

    // ============ BATCH-FULL ============
    if (op === 'batch-full') {
      const { batchId } = query;
      if (!/^[a-f0-9]{24}$/.test(batchId || '')) return res.status(400).json({ error: 'batchId required' });

      const batch = await upstreamQ('/v3/batches/' + batchId + '/details');
      const subjects = (batch.subjects || []).map(mapSubject);

      const detailed = [];
      for (const s of subjects) {
        const tagRes = await fetchTags(batchId, s.id);
        const tags = tagRes.tags.map(mapTag);
        const lects = [];
        if (tags.length > 0) {
          try {
            const arr = await fetchLectures(batchId, s.id, {
              tagId: tags[0].tagId,
              tag: tags[0].tag,
              skip: 0, limit: 50,
            });
            lects.push(...arr.map(mapLecture));
          } catch {}
        }
        detailed.push({
          subject: s,
          tags,
          lectures: lects,
        });
      }

      return res.status(200).json({
        batch: {
          id: batch._id,
          name: batch.batchName,
          byName: batch.byName,
          exam: batch.exam,
          class: batch.class,
          language: batch.language,
          config: {
            isPremium: batch.config?.isPremium,
            enableDpp: batch.config?.enableDpp,
            enableNotes: batch.config?.enableNotes,
          },
        },
        subjects: detailed,
      });
    }

    return res.status(400).json({
      error: 'Unknown op',
      ops: ['health','batches','batch','subjects','tags','lectures','dpps','stream','raw','debug-token','all','batch-full'],
    });
  } catch (e) {
    console.error('[proxy] error:', e);
    return res.status(500).json({ error: 'Internal error', message: e.message });
  }
};
