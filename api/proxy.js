// api/proxy.js — v9 FINAL
// Fixed: Buffer-based encryption (Vercel compatible), debug-today, all endpoints

const crypto = require('crypto');

const UPSTREAM_BASE = 'https://civicswallah.nextmate.workers.dev';
const FALLBACK_BASE = 'https://trms-ec381a811f48.herokuapp.com';
const UPSTREAM_TOKEN = process.env.UPSTREAM_TOKEN ||
  'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.e30.t-IDcSemACt8x4iTMCda8Yhe3iZaWbvV5XKSTbuAn0M';

const PARTNER_KEYS = new Set((process.env.PARTNER_KEYS || '').split(',').map(k => k.trim()).filter(Boolean));
const RATE_LIMIT = parseInt(process.env.RATE_LIMIT_PER_MIN || '60', 10);
const rateStore = new Map();

// ---------- crypto (Buffer-based, Vercel safe) ----------
const XOR_KEY = Buffer.from('ns-v4-shield-9f2a', 'utf8');
const D_KEY = [95, 58, 140, 30, 123, 77, 146, 110];

function encodePath(path) {
  const t = Buffer.from(JSON.stringify({ path }), 'utf8');
  const n = Buffer.alloc(t.length);
  for (let i = 0; i < t.length; i++) n[i] = t[i] ^ XOR_KEY[i % XOR_KEY.length];
  return n.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function decodePath(token) {
  try {
    const b64 = token.replace(/-/g, '+').replace(/_/g, '/');
    const pad = b64.length % 4 === 0 ? '' : '='.repeat(4 - (b64.length % 4));
    const bytes = Buffer.from(b64 + pad, 'base64');
    const dec = Buffer.alloc(bytes.length);
    for (let i = 0; i < bytes.length; i++) dec[i] = bytes[i] ^ XOR_KEY[i % XOR_KEY.length];
    return JSON.parse(dec.toString('utf8'));
  } catch { return null; }
}

// Direct payload decrypt — Buffer-based (Vercel safe)
function decryptPayload(payload) {
  if (!payload || typeof payload !== 'string') return null;
  try {
    const b64 = payload.replace(/-/g, '+').replace(/_/g, '/');
    const pad = b64.length % 4 === 0 ? '' : '='.repeat(4 - (b64.length % 4));
    const bytes = Buffer.from(b64 + pad, 'base64');
    
    // Try plain JSON first
    try {
      return JSON.parse(bytes.toString('utf8'));
    } catch {}
    
    // XOR fallback
    const dec = Buffer.alloc(bytes.length);
    for (let i = 0; i < bytes.length; i++) dec[i] = bytes[i] ^ XOR_KEY[i % XOR_KEY.length];
    return JSON.parse(dec.toString('utf8'));
  } catch (e) {
    console.error('[decryptPayload] failed:', e.message);
    return null;
  }
}

function decryptQ(obj) {
  if (!obj || typeof obj.payload !== 'string') return obj;
  const result = decryptPayload(obj.payload);
  return result !== null ? result : obj;
}

function encodeD(obj) {
  const t = Buffer.from(JSON.stringify(obj), 'utf8');
  const nonce = crypto.randomBytes(4);
  const r = Buffer.alloc(5 + t.length);
  r[0] = 167;
  r[1] = nonce[0]; r[2] = nonce[1]; r[3] = nonce[2]; r[4] = nonce[3];
  for (let i = 0; i < t.length; i++) {
    r[5 + i] = t[i] ^ D_KEY[(i + nonce[i & 3]) & 7] ^ nonce[(i + 1) & 3] ^ ((i * 13) & 255);
  }
  return r.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function decodeD(enc) {
  const t = (enc || '').trim();
  if (!t) return '';
  if (t.length % 2 === 0 && /^[0-9a-f]+$/i.test(t)) {
    const bytes = Buffer.from(t, 'hex');
    const out = Buffer.alloc(bytes.length);
    for (let i = 0; i < bytes.length; i++) out[i] = bytes[i] ^ D_KEY[i % D_KEY.length];
    return out.toString('utf8');
  }
  const b64 = t.replace(/-/g, '+').replace(/_/g, '/');
  const pad = b64.length % 4 === 0 ? '' : '='.repeat(4 - (b64.length % 4));
  const n = Buffer.from(b64 + pad, 'base64');
  if (n.length >= 5 && n[0] === 167) {
    const nonce = [n[1], n[2], n[3], n[4]];
    const out = Buffer.alloc(n.length - 5);
    for (let i = 0; i < out.length; i++) {
      out[i] = n[5 + i] ^ D_KEY[(i + nonce[i & 3]) & 7] ^ nonce[(i + 1) & 3] ^ ((i * 13) & 255);
    }
    return out.toString('utf8');
  }
  const out = Buffer.alloc(n.length);
  for (let i = 0; i < n.length; i++) out[i] = n[i] ^ D_KEY[i % D_KEY.length];
  return out.toString('utf8');
}

// ---------- upstream ----------
const COMMON_HEADERS = {
  'Accept': 'application/json, text/plain, */*',
  'Authorization': 'Bearer ' + UPSTREAM_TOKEN,
  'token': UPSTREAM_TOKEN,
  'client-type': 'WEB',
  'client_type': 'WEB',
  'client-version': '1.0.0',
  'X-Shield-Encode': '1',
};

function rid() {
  return 'client_' + Math.random().toString(36).substring(2, 12) + Math.random().toString(36).substring(2, 10);
}

// Direct fetch + decrypt — no nested try/catch
async function fetchAndDecrypt(path, timeout = 30000) {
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
      const text = await res.text();
      
      let json;
      try { json = JSON.parse(text); } catch (e) { lastErr = e; continue; }
      
      if (json.payload) {
        const decrypted = decryptPayload(json.payload);
        if (decrypted !== null) return decrypted;
        console.error('[fetchAndDecrypt] decryptPayload returned null for', path, 'payload length:', json.payload.length);
        lastErr = new Error('Decryption failed');
        continue;
      }
      return json;
    } catch (e) { 
      console.error('[fetchAndDecrypt] Error:', e.message);
      lastErr = e; 
    }
  }
  throw lastErr || new Error('fetchAndDecrypt failed');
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

// ---------- mappers ----------
function mapLecture(l) {
  return {
    id: l._id,
    scheduleId: l._id,
    topic: l.topic || l.title,
    subject: l.subject,
    batchSubjectId: l.batchSubjectId,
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
    url: l.url || null,
    urlType: l.urlType || null,
    tags: (l.tags || []).map(t => ({ id: t._id, name: t.name })),
  };
}

function mapSubject(s) {
  return {
    id: s._id, name: s.subject, slug: s.slug,
    tagCount: s.tagCount || 0, lectureCount: s.lectureCount || 0,
    teachers: (s.teacherIds || []).map(t => ({ name: `${t.firstName || ''} ${t.lastName || ''}`.trim(), subject: t.subject })),
  };
}

// ---------- auth ----------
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

// ---------- help ----------
function getHelp(baseUrl) {
  return {
    service: 'civics-proxy-v9',
    base_url: baseUrl,
    note: 'All endpoints. Buffer-based crypto for Vercel compatibility.',
    endpoints: {
      batches: {
        list: `?op=batches&page=1&limit=24&exam=all&cls=all&q=`,
        detail: `?op=batch&id={batchId}`,
        today: `?op=today&batchId={batchId}`,
        announcements: `?op=announcements&batchId={batchId}`,
        test_series: `?op=test-series&batchId={batchId}`,
      },
      subjects: {
        list: `?op=subjects&id={batchId}`,
        topics: `?op=topics&batchId={batchId}&subjectId={subjectId}`,
        units: `?op=topics&batchId={batchId}&subjectId={subjectId}&batchTagType=UNITS`,
      },
      content: {
        lectures: `?op=lectures&batchId={batchId}&subjectId={subjectId}`,
        lectures_by_tag: `?op=lectures&batchId={batchId}&subjectId={subjectId}&tagId={tagId}&tag={tag}`,
        contents: `?op=contents&batchId={batchId}&subjectId={subjectId}&contentType={contentType}`,
        notes: `?op=notes&batchId={batchId}&subjectId={subjectId}&scheduleId={scheduleId}`,
        schedule: `?op=schedule&batchId={batchId}&subjectId={subjectId}&scheduleId={scheduleId}`,
      },
      dpps_tests: {
        dpps: `?op=dpps&batchId={batchId}&subjectId={subjectId}`,
        exercise: `?op=exercise&batchId={batchId}&subjectId={subjectId}&tagId={tagId}&tag={tag}`,
        test_questions: `?op=test-questions&testId={testId}`,
        test_details: `?op=test-details&testId={testId}`,
      },
      media: {
        stream: `?op=stream&videoId={videoId}&topicId={topicId}`,
        pdf: `?op=pdf&t={encoded}`,
        media: `?op=media&t={encoded}&local=1`,
        download: `?op=download-lecture&streamUrl={encoded}&title={title}`,
      },
      advanced: {
        raw: `?op=raw&path={path}`,
        debug_token: `?op=debug-token&t={token}`,
        debug_today: `?op=debug-today&batchId={batchId}`,
        debug_env: `?op=debug-env`,
      },
    },
    content_types: ['LECTURES', 'NOTES', 'DPP_PDF', 'DPP_VIDEOS', 'DPP_QUIZ', 'exercises'],
    quick_ids: {
      project45_batch: '6b0164724ccb8d05f6644d1d',
      project45_notices: '6b096b6aa0b2b453e623506c',
      project45_maths: '6b020937775ff7934ada5124',
      project45_maths_tagId: '6b0d84a6c7145930a22cab10',
      project45_maths_tag: 'triangles-724861',
    },
  };
}

// ---------- main ----------
module.exports = async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', process.env.ALLOWED_ORIGIN || '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, x-api-key');
  if (req.method === 'OPTIONS') return res.status(204).end();

  const url = new URL(req.url, 'http://localhost');
  const query = Object.fromEntries(url.searchParams);
  const op = (query.op || '').toLowerCase();
  const baseUrl = `https://${req.headers.host || 'thestudysquad.vercel.app'}/api/proxy`;

  if (op === 'health' || !op) {
    return res.status(200).json({ ok: true, service: 'civics-proxy-v9', public_mode: PARTNER_KEYS.size === 0, time: new Date().toISOString() });
  }

  if (op === 'help') return res.status(200).json(getHelp(baseUrl));

  // ===== DEBUG ENV (no auth) =====
  if (op === 'debug-env') {
    return res.status(200).json({
      nodeVersion: process.version,
      hasTextDecoder: typeof TextDecoder !== 'undefined',
      hasTextEncoder: typeof TextEncoder !== 'undefined',
      hasBuffer: typeof Buffer !== 'undefined',
      hasFetch: typeof fetch !== 'undefined',
      hasCrypto: typeof crypto !== 'undefined',
      runtime: process.env.VERCEL ? 'vercel' : 'local',
      region: process.env.VERCEL_REGION || 'unknown',
    });
  }

  // ===== DEBUG TOKEN (no auth) =====
  if (op === 'debug-token') {
    const t = query.t;
    if (!t) return res.status(400).json({ error: 't required' });
    return res.status(200).json({ decoded: decodePath(t) });
  }

  // ===== DEBUG TODAY (no auth) =====
  if (op === 'debug-today') {
    const { batchId } = query;
    if (!batchId) return res.status(400).json({ error: 'batchId required' });
    
    const path = '/v2/batches/' + batchId + '/today-classes';
    const token = encodePath(path);
    const url2 = UPSTREAM_BASE + '/api/q?t=' + encodeURIComponent(token);
    
    try {
      const res2 = await fetch(url2, {
        headers: { ...COMMON_HEADERS, randomId: rid() },
        signal: AbortSignal.timeout(20000),
      });
      
      const text = await res2.text();
      let json;
      try { json = JSON.parse(text); } catch (e) {
        return res.status(200).json({ stage: 'json_parse_failed', error: e.message, textPreview: text.slice(0, 500) });
      }
      
      const payload = json.payload || '';
      
      let plainResult = null, plainError = null;
      try {
        const b64 = payload.replace(/-/g, '+').replace(/_/g, '/');
        const pad = b64.length % 4 === 0 ? '' : '='.repeat(4 - (b64.length % 4));
        const bytes = Buffer.from(b64 + pad, 'base64');
        plainResult = JSON.parse(bytes.toString('utf8'));
      } catch (e) { plainError = e.message; }
      
      let xorResult = null, xorError = null;
      try {
        const b64 = payload.replace(/-/g, '+').replace(/_/g, '/');
        const pad = b64.length % 4 === 0 ? '' : '='.repeat(4 - (b64.length % 4));
        const bytes = Buffer.from(b64 + pad, 'base64');
        const dec = Buffer.alloc(bytes.length);
        for (let i = 0; i < bytes.length; i++) dec[i] = bytes[i] ^ XOR_KEY[i % XOR_KEY.length];
        xorResult = JSON.parse(dec.toString('utf8'));
      } catch (e) { xorError = e.message; }
      
      return res.status(200).json({
        upstreamStatus: res2.status,
        textLength: text.length,
        payloadLength: payload.length,
        payloadPreview: payload.slice(0, 100),
        plainResult: plainResult ? (Array.isArray(plainResult) ? 'array[' + plainResult.length + ']' : typeof plainResult) : null,
        plainError,
        xorResult: xorResult ? (Array.isArray(xorResult) ? 'array[' + xorResult.length + ']' : typeof xorResult) : null,
        xorError,
        xorFirstItem: xorResult && Array.isArray(xorResult) && xorResult.length > 0 ? JSON.stringify(xorResult[0]).slice(0, 300) : null,
      });
    } catch (e) {
      return res.status(500).json({ error: e.message, stack: e.stack });
    }
  }

  const a = auth(req, query);
  if (!a.ok) return res.status(a.status).json({ error: a.error });
  const rl = rateLimit(a.key);
  if (!rl.ok) { res.setHeader('Retry-After', String(rl.retryAfter)); return res.status(429).json({ error: 'Rate limit exceeded' }); }
  res.setHeader('X-RateLimit-Remaining', String(rl.remaining));

  try {
    // ===== BATCHES =====
    if (op === 'batches') {
      const page = Math.max(1, parseInt(query.page) || 1);
      const limit = Math.min(100, Math.max(1, parseInt(query.limit) || 24));
      const data = await upstreamD({ op: 'batches_query', page, limit, exam: query.exam || 'all', cls: query.cls || 'all', q: query.q || '' });
      return res.status(200).json({
        total: data.total, filteredTotal: data.filteredTotal, page: data.page, limit: data.limit,
        items: (data.items || []).map(b => ({ id: b.batch_id, name: b.name, byName: b.byName, exam: b.exam, class: b.class, language: b.language, amount: b.amount, photo: b.photo })),
      });
    }

    // ===== BATCH DETAIL =====
    if (op === 'batch') {
      const id = query.id;
      if (!/^[a-f0-9]{24}$/.test(id || '')) return res.status(400).json({ error: 'id required' });
      const data = await fetchAndDecrypt('/v3/batches/' + id + '/details');
      return res.status(200).json({
        id: data._id, name: data.batchName, byName: data.byName, exam: data.exam, class: data.class, language: data.language,
        description: data.description, previewImage: data.config?.previewImageUrl,
        subjects: (data.subjects || []).map(mapSubject),
        config: { isPremium: data.config?.isPremium, enableDpp: data.config?.enableDpp, enableNotes: data.config?.enableNotes },
      });
    }

    // ===== SUBJECTS =====
    if (op === 'subjects') {
      const id = query.id;
      if (!/^[a-f0-9]{24}$/.test(id || '')) return res.status(400).json({ error: 'id required' });
      const data = await fetchAndDecrypt('/v3/batches/' + id + '/details');
      return res.status(200).json((data.subjects || []).map(mapSubject));
    }

    // ===== TOPICS =====
    if (op === 'topics') {
      const { batchId, subjectId, page = 1, limit = 50, batchTagType } = query;
      if (!/^[a-f0-9]{24}$/.test(batchId || '') || !/^[a-f0-9]{24}$/.test(subjectId || '')) {
        return res.status(400).json({ error: 'batchId & subjectId required' });
      }
      let p = `/batch-service/v1/batch-tags/${batchId}/subject/${subjectId}/topics?page=${page}&limit=${limit}`;
      if (batchTagType) p += `&batchTagType=${encodeURIComponent(batchTagType)}`;
      const data = await fetchAndDecrypt(p);
      return res.status(200).json(data);
    }

    // ===== TODAY (FIXED — direct fetch) =====
    if (op === 'today') {
      const { batchId } = query;
      if (!/^[a-f0-9]{24}$/.test(batchId || '')) return res.status(400).json({ error: 'batchId required' });
      
      try {
        const path = '/v2/batches/' + batchId + '/today-classes';
        const token = encodePath(path);
        const url2 = UPSTREAM_BASE + '/api/q?t=' + encodeURIComponent(token);
        
        const res2 = await fetch(url2, {
          headers: { ...COMMON_HEADERS, randomId: rid() },
          signal: AbortSignal.timeout(20000),
        });
        
        if (!res2.ok) throw new Error('HTTP ' + res2.status);
        
        const text = await res2.text();
        const json = JSON.parse(text);
        const decrypted = decryptPayload(json.payload);
        
        if (!Array.isArray(decrypted)) {
          throw new Error('Decrypted data is not array: ' + typeof decrypted);
        }
        
        return res.status(200).json({
          count: decrypted.length,
          classes: decrypted.map(mapLecture),
        });
      } catch (e) {
        return res.status(500).json({ error: e.message, stack: e.stack });
      }
    }

    // ===== SCHEDULE =====
    if (op === 'schedule') {
      const { batchId, subjectId, scheduleId } = query;
      if (!/^[a-f0-9]{24}$/.test(batchId || '') || !/^[a-f0-9]{24}$/.test(subjectId || '') || !scheduleId) {
        return res.status(400).json({ error: 'batchId, subjectId, scheduleId required' });
      }
      const data = await fetchAndDecrypt(`/v1/batches/${batchId}/subject/${subjectId}/schedule/${scheduleId}`);
      return res.status(200).json(data);
    }

    // ===== NOTES =====
    if (op === 'notes') {
      const { batchId, subjectId, scheduleId } = query;
      if (!/^[a-f0-9]{24}$/.test(batchId || '') || !/^[a-f0-9]{24}$/.test(subjectId || '') || !scheduleId) {
        return res.status(400).json({ error: 'batchId, subjectId, scheduleId required' });
      }
      const data = await fetchAndDecrypt(`/v1/batches/${batchId}/subject/${subjectId}/schedule/${scheduleId}`);
      const notes = [];
      if (data.attachments) {
        for (const att of data.attachments) {
          notes.push({ id: att._id, title: att.name || att.title, url: att.baseUrl && att.key ? att.baseUrl + att.key : att.url, type: att.type || 'pdf' });
        }
      }
      return res.status(200).json({ scheduleId, topic: data.topic || data.title, hasAttachment: !!data.hasAttachment, noteCount: notes.length, notes });
    }

    // ===== LECTURES =====
    if (op === 'lectures') {
      const { batchId, subjectId, tagId, tag } = query;
      if (!/^[a-f0-9]{24}$/.test(batchId || '') || !/^[a-f0-9]{24}$/.test(subjectId || '')) return res.status(400).json({ error: 'batchId & subjectId required' });
      const skip = Math.max(0, parseInt(query.skip) || 0);
      const limit = Math.min(100, Math.max(1, parseInt(query.limit) || 50));
      let p = `/batch-service/v3/batch-subject-schedules/${batchId}/subject/${subjectId}/contents?skip=${skip}&limit=${limit}&contentType=LECTURES`;
      if (tagId) p += `&tagId=${encodeURIComponent(tagId)}`;
      if (tag) p += `&tag=${encodeURIComponent(tag)}`;
      const data = await fetchAndDecrypt(p);
      const arr = Array.isArray(data) ? data : (data?.items || []);
      return res.status(200).json({ count: arr.length, tagId: tagId || null, tag: tag || null, lectures: arr.map(mapLecture) });
    }

    // ===== CONTENTS =====
    if (op === 'contents') {
      const { batchId, subjectId, contentType = 'LECTURES', tagId, tag } = query;
      if (!/^[a-f0-9]{24}$/.test(batchId || '') || !/^[a-f0-9]{24}$/.test(subjectId || '')) return res.status(400).json({ error: 'batchId & subjectId required' });
      const skip = Math.max(0, parseInt(query.skip) || 0);
      const limit = Math.min(100, Math.max(1, parseInt(query.limit) || 50));
      let p = `/batch-service/v3/batch-subject-schedules/${batchId}/subject/${subjectId}/contents?skip=${skip}&limit=${limit}&contentType=${encodeURIComponent(contentType)}`;
      if (tagId) p += `&tagId=${encodeURIComponent(tagId)}`;
      if (tag) p += `&tag=${encodeURIComponent(tag)}`;
      const data = await fetchAndDecrypt(p);
      const arr = Array.isArray(data) ? data : (data?.items || []);
      return res.status(200).json({ count: arr.length, contentType, items: arr.map(mapLecture) });
    }

    // ===== EXERCISE =====
    if (op === 'exercise') {
      const { batchId, subjectId, tagId, tag } = query;
      if (!/^[a-f0-9]{24}$/.test(batchId || '') || !/^[a-f0-9]{24}$/.test(subjectId || '')) return res.status(400).json({ error: 'batchId & subjectId required' });
      const skip = Math.max(0, parseInt(query.skip) || 0);
      const limit = Math.min(100, Math.max(1, parseInt(query.limit) || 50));
      let p = `/batch-service/v3/batch-subject-schedules/${batchId}/subject/${subjectId}/contents?skip=${skip}&limit=${limit}&contentType=exercises`;
      if (tagId) p += `&tagId=${encodeURIComponent(tagId)}`;
      if (tag) p += `&tag=${encodeURIComponent(tag)}`;
      const data = await fetchAndDecrypt(p);
      const arr = Array.isArray(data) ? data : (data?.items || []);
      return res.status(200).json({
        count: arr.length,
        exercises: arr.map(e => ({
          id: e._id, title: e.topic || e.title || e.name, date: e.date, status: e.status,
          isFree: !!e.isFree, isLocked: !!e.isLocked,
          exerciseIds: (e.exerciseIds || []).map(ex => ({
            type: ex.type, title: ex.title,
            content: (ex.content || []).map(c => ({ exerciseId: c.exerciseId, totalQuestions: c.exerciseDetails?.totalQuestions, totalMarks: c.exerciseDetails?.totalMarks })),
          })),
        })),
      });
    }

    // ===== DPPS =====
    if (op === 'dpps') {
      const { batchId, subjectId, chapterId } = query;
      if (!/^[a-f0-9]{24}$/.test(batchId || '') || !/^[a-f0-9]{24}$/.test(subjectId || '')) return res.status(400).json({ error: 'batchId & subjectId required' });
      const page = Math.max(1, parseInt(query.page) || 1);
      const limit = Math.min(100, Math.max(1, parseInt(query.limit) || 20));
      let p = `/v3/test-service/tests/new-dpp-list?page=${page}&batchId=${batchId}&batchSubjectId=${subjectId}&dppType=ALL&limit=${limit}`;
      if (chapterId) p += `&chapterId=${encodeURIComponent(chapterId)}`;
      const data = await fetchAndDecrypt(p);
      const arr = Array.isArray(data) ? data : (data.items || []);
      return res.status(200).json({
        count: arr.length,
        dpps: arr.map(d => ({
          id: d._id, status: d.status, date: d.date, isFree: !!d.isFree,
          title: d.exerciseIds?.[0]?.title,
          exerciseId: d.exerciseIds?.[0]?.content?.[0]?.exerciseId,
          totalQuestions: d.exerciseIds?.[0]?.content?.[0]?.exerciseDetails?.totalQuestions,
          totalMarks: d.exerciseIds?.[0]?.content?.[0]?.exerciseDetails?.totalMarks,
        })),
      });
    }

    // ===== TEST QUESTIONS =====
    if (op === 'test-questions') {
      const { testId } = query;
      if (!testId) return res.status(400).json({ error: 'testId required' });
      const attempts = [
        `/v3/test-service/tests/${testId}/questions`,
        `/v2/tests/${testId}/questions`,
        `/v1/tests/${testId}/questions`,
      ];
      for (const p of attempts) {
        try {
          const data = await fetchAndDecrypt(p, 10000);
          if (data && (Array.isArray(data) || typeof data === 'object')) {
            return res.status(200).json({ source: p, testId, data });
          }
        } catch {}
      }
      return res.status(404).json({ error: 'Test questions not found', testId, tried: attempts });
    }

    // ===== TEST DETAILS =====
    if (op === 'test-details') {
      const { testId } = query;
      if (!testId) return res.status(400).json({ error: 'testId required' });
      const data = await fetchAndDecrypt(`/v3/test-service/tests/${testId}/details`);
      return res.status(200).json({ testId, data });
    }

    // ===== TEST SERIES =====
    if (op === 'test-series') {
      const { batchId } = query;
      if (!/^[a-f0-9]{24}$/.test(batchId || '')) return res.status(400).json({ error: 'batchId required' });
      try {
        const data = await fetchAndDecrypt(`/v1/batches/${batchId}/test-series`);
        return res.status(200).json({ batchId, data });
      } catch (e) {
        return res.status(200).json({ batchId, data: [], error: e.message });
      }
    }

    // ===== ANNOUNCEMENTS =====
    if (op === 'announcements') {
      const { batchId } = query;
      if (!/^[a-f0-9]{24}$/.test(batchId || '')) return res.status(400).json({ error: 'batchId required' });
      const attempts = [
        `/v1/batches/${batchId}/announcements`,
        `/v2/batches/${batchId}/announcements`,
      ];
      for (const p of attempts) {
        try {
          const data = await fetchAndDecrypt(p, 6000);
          const arr = Array.isArray(data) ? data : (data.items || data.announcements || []);
          if (Array.isArray(arr)) {
            return res.status(200).json({
              source: p, count: arr.length,
              announcements: arr.map(a => ({ id: a._id, title: a.title || a.name, content: a.content || a.description, date: a.createdAt || a.date })),
            });
          }
        } catch {}
      }
      return res.status(200).json({ count: 0, announcements: [] });
    }

    // ===== STREAM =====
    if (op === 'stream') {
      const { videoId, topicId, batchId, subjectId } = query;
      if (!videoId || !topicId) return res.status(400).json({ error: 'videoId & topicId required' });
      const params = { videoId, topicId, fresh: '1' };
      if (batchId) params.batchId = batchId;
      if (subjectId) params.subjectId = subjectId;
      const qs = new URLSearchParams(params).toString();
      const res2 = await fetch(UPSTREAM_BASE + '/api/stream-url?' + qs, {
        headers: { ...COMMON_HEADERS, randomId: rid() },
        signal: AbortSignal.timeout(15000),
      });
      if (!res2.ok) throw new Error('stream HTTP ' + res2.status);
      const data = await res2.json();
      if (data.success && data.data?.hlsUrl) {
        return res.status(200).json({ success: true, streamUrl: UPSTREAM_BASE + data.data.hlsUrl, isHls: true });
      }
      return res.status(200).json(data);
    }

    // ===== PDF =====
    if (op === 'pdf') {
      const t = query.t;
      if (!t) return res.status(400).json({ error: 't required' });
      const res2 = await fetch(UPSTREAM_BASE + '/api/pdf?t=' + encodeURIComponent(t) + '&filename=document.pdf', {
        headers: COMMON_HEADERS, signal: AbortSignal.timeout(20000),
      });
      if (!res2.ok) throw new Error('PDF HTTP ' + res2.status);
      res.setHeader('Content-Type', res2.headers.get('content-type') || 'application/pdf');
      return res.status(200).send(Buffer.from(await res2.arrayBuffer()));
    }

    // ===== MEDIA =====
    if (op === 'media') {
      const t = query.t;
      if (!t) return res.status(400).json({ error: 't required' });
      const local = query.local ? '&local=1' : '';
      const res2 = await fetch(UPSTREAM_BASE + '/api/m?t=' + encodeURIComponent(t) + local, {
        headers: COMMON_HEADERS, signal: AbortSignal.timeout(20000),
      });
      if (!res2.ok) throw new Error('Media HTTP ' + res2.status);
      res.setHeader('Content-Type', res2.headers.get('content-type') || 'application/vnd.apple.mpegurl');
      return res.status(200).send(Buffer.from(await res2.arrayBuffer()));
    }

    // ===== DOWNLOAD =====
    if (op === 'download-lecture') {
      const { streamUrl, title } = query;
      if (!streamUrl) return res.status(400).json({ error: 'streamUrl required' });
      const fn = title || 'lecture.mp4';
      const res2 = await fetch(UPSTREAM_BASE + '/api/download-lecture?streamUrl=' + encodeURIComponent(streamUrl) + '&title=' + encodeURIComponent(fn), {
        headers: COMMON_HEADERS, signal: AbortSignal.timeout(120000),
      });
      if (!res2.ok) throw new Error('Download HTTP ' + res2.status);
      res.setHeader('Content-Type', 'video/mp4');
      res.setHeader('Content-Disposition', `attachment; filename="${fn}"`);
      return res.status(200).send(Buffer.from(await res2.arrayBuffer()));
    }

    // ===== ALL =====
    if (op === 'all') {
      const { batchId, subjectId } = query;
      if (!/^[a-f0-9]{24}$/.test(batchId || '')) return res.status(400).json({ error: 'batchId required' });
      const batch = await fetchAndDecrypt('/v3/batches/' + batchId + '/details');
      const subjects = (batch.subjects || []).map(mapSubject);
      const subId = subjectId || subjects[0]?.id;
      let lectures = [];
      if (subId) {
        try {
          const p = `/batch-service/v3/batch-subject-schedules/${batchId}/subject/${subId}/contents?skip=0&limit=50&contentType=LECTURES`;
          const data = await fetchAndDecrypt(p);
          lectures = (Array.isArray(data) ? data : (data?.items || [])).map(mapLecture);
        } catch {}
      }
      return res.status(200).json({
        batch: { id: batch._id, name: batch.batchName, byName: batch.byName, exam: batch.exam, class: batch.class, language: batch.language },
        subjects, currentSubjectId: subId, lectures,
      });
    }

    // ===== BATCH FULL =====
    if (op === 'batch-full') {
      const { batchId } = query;
      if (!/^[a-f0-9]{24}$/.test(batchId || '')) return res.status(400).json({ error: 'batchId required' });
      const batch = await fetchAndDecrypt('/v3/batches/' + batchId + '/details');
      const subjects = (batch.subjects || []).map(mapSubject);
      const detailed = [];
      for (const s of subjects) {
        try {
          const p = `/batch-service/v3/batch-subject-schedules/${batchId}/subject/${s.id}/contents?skip=0&limit=50&contentType=LECTURES`;
          const data = await fetchAndDecrypt(p);
          detailed.push({ subject: s, lectures: (Array.isArray(data) ? data : (data?.items || [])).map(mapLecture) });
        } catch {
          detailed.push({ subject: s, lectures: [] });
        }
      }
      return res.status(200).json({
        batch: { id: batch._id, name: batch.batchName, byName: batch.byName, exam: batch.exam, class: batch.class, language: batch.language },
        subjects: detailed,
      });
    }

    // ===== RAW =====
    if (op === 'raw') {
      let p = query.path;
      if (!p) return res.status(400).json({ error: 'path required' });
      if (!p.startsWith('/')) p = '/' + p;
      const data = await fetchAndDecrypt(p);
      return res.status(200).json(data);
    }

    return res.status(400).json({ error: 'Unknown op', help: `${baseUrl}?op=help` });
  } catch (e) {
    console.error('[proxy] error:', e);
    return res.status(500).json({ error: 'Internal error', message: e.message });
  }
};
