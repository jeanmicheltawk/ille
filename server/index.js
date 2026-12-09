// index.js — the API server.
// Run with: npm install && npm start   (from inside the /server folder)

const express = require('express');
const cors = require('cors');
const compression = require('compression');
const multer = require('multer');
const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');
const path = require('path');
const fs = require('fs');
const {
  query,
  initDb,
  modelFromRow,
  serviceFromRow,
  submissionFromRow,
  categoryFromRow,
  subscriberFromRow,
  siteFormFromRow,
  customFormFromRow,
  applicationFromRow,
  bookingFromRow,
} = require('./db');
const email = require('./email');
const { normalizeFormFields, combinedBookingDates } = require('./formFields');
const {
  normalizeMediaRef,
  normalizeMediaRefList,
  storeFile,
  fetchMedia,
  collectMediaIds,
  deleteUnreferencedMedia,
} = require('./media');
const { sendMedia } = require('./mediaOptimizer');

// Last-resort guards: a failed async task must never take the whole server
// down (and lose any form emails still waiting to be sent).
process.on('unhandledRejection', (reason) => {
  console.error('[process] unhandled promise rejection:', reason);
});
process.on('uncaughtException', (err) => {
  console.error('[process] uncaught exception:', err);
});

const app = express();
const PORT = process.env.PORT || 3000;

// Express 4 does not catch errors thrown by async route handlers. Wrap every
// handler so a rejected promise is passed to the error middleware (500 JSON)
// instead of becoming an unhandled rejection.
function wrapAsync(fn) {
  if (typeof fn !== 'function' || fn.length === 4) return fn; // leave error handlers alone
  return function wrapped(req, res, next) {
    try {
      const result = fn(req, res, next);
      if (result && typeof result.catch === 'function') result.catch(next);
      return result;
    } catch (err) {
      return next(err);
    }
  };
}
for (const method of ['get', 'post', 'put', 'patch', 'delete']) {
  const original = app[method].bind(app);
  app[method] = (path, ...handlers) =>
    // app.get('setting') with one argument reads an app setting — not a route.
    handlers.length ? original(path, ...handlers.map(wrapAsync)) : original(path);
}
const JWT_SECRET = process.env.JWT_SECRET || 'dev-secret-change-me-in-production';

app.use(cors());
// gzip JSON + the Angular bundle (media is already compressed, skip it).
app.use(compression({
  filter: (req, res) => !(req.path || '').startsWith('/api/media/') && compression.filter(req, res),
}));
app.use(express.json({ limit: '2mb' }));

const memoryStorage = multer.memoryStorage();
const upload = multer({ storage: memoryStorage, limits: { fileSize: 25 * 1024 * 1024 } });
const uploadVideo = multer({ storage: memoryStorage, limits: { fileSize: 100 * 1024 * 1024 } });

function requireAuth(req, res, next) {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : null;
  if (!token) return res.status(401).json({ error: 'Not authenticated' });
  try {
    req.user = jwt.verify(token, JWT_SECRET);
    next();
  } catch {
    return res.status(401).json({ error: 'Invalid or expired session' });
  }
}

// ============================================================
// MEDIA (binary stored in PostgreSQL)
// ============================================================
// Images are resized + cached on disk (capped at 1600px WebP; ?w=640 for smaller,
// ?download=1 / ?original=1 for the raw file). Videos get Range support.
app.get('/api/media/:id', async (req, res, next) => {
  try {
    const { id } = req.params;
    if (!/^m_[A-Za-z0-9_]+$/.test(id)) return res.status(404).send('Not found');
    const asDownload = req.query.download != null && req.query.download !== '0';
    const found = await sendMedia(req, res, {
      key: `ille:${id}`,
      getMeta: async () => {
        const { rows } = await query('SELECT filename, mime_type FROM media_files WHERE id = $1', [id]);
        return rows[0] ? { mime: rows[0].mime_type, filename: rows[0].filename } : null;
      },
      getData: async () => (await fetchMedia(query, id))?.data || null,
      setHeaders: (response, meta) => {
        const filename = String(meta.filename || id)
          .replace(/["\r\n\\]/g, '')
          .replace(/[^\w.\-]+/g, '_')
          .slice(0, 120) || id;
        response.setHeader(
          'Content-Disposition',
          `${asDownload ? 'attachment' : 'inline'}; filename="${filename}"`,
        );
      },
    });
    if (!found) return res.status(404).send('Not found');
  } catch (err) {
    next(err);
  }
});

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const EMAIL_EXTRACT_RE = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;
const SUBSCRIBER_TOPICS = new Set(['models', 'community']);
const MAX_SUBSCRIBER_IMPORT = 5000;

function parseEmailList(input) {
  const text = Array.isArray(input) ? input.join('\n') : String(input || '');
  const emails = [];
  const seen = new Set();
  const invalid = [];
  const matches = text.match(EMAIL_EXTRACT_RE) || [];
  for (const match of matches) {
    const raw = match.trim().toLowerCase();
    if (!EMAIL_RE.test(raw)) {
      invalid.push(raw);
      continue;
    }
    if (seen.has(raw)) continue;
    seen.add(raw);
    emails.push(raw);
  }
  return { emails, invalid };
}

function subscriberTopic(sub) {
  if (sub?.topic === 'community' || sub?.topic === 'models') return sub.topic;
  const src = String(sub?.source || '');
  const parts = src.split(':');
  return parts[1] === 'community' ? 'community' : 'models';
}

function uniqueSubscribersByEmail(subs, preferTopic = 'models') {
  const map = new Map();
  for (const sub of subs) {
    const current = map.get(sub.email);
    if (!current || subscriberTopic(sub) === preferTopic) {
      map.set(sub.email, sub);
    }
  }
  return [...map.values()];
}

async function activeSubscribers(topic = null) {
  const params = [];
  let sql = 'SELECT * FROM newsletter_subscriptions WHERE active = TRUE';
  if (topic && SUBSCRIBER_TOPICS.has(topic)) {
    params.push(topic);
    sql += ' AND topic = $1';
  }
  const { rows } = await query(sql, params);
  return rows;
}

function notifyNewModel(model) {
  const published = !!model?.published;

  if (!published) {
    return;
  }

  activeSubscribers('models')
    .then((subs) => {
      if (!subs.length) {
        return null;
      }
      return email.notifySubscribers(subs, (sub) =>
        email.sendNewModelNotice(sub.email, sub.unsubscribeToken, model),
      );
    })
    .catch((err) => {
      console.error('[email] notifyNewModel FAILED', {
        message: err?.message,
        code: err?.code,
        response: err?.response,
        stack: err?.stack,
      });
    });
}

function digitalsNameSlug(name) {
  return (name || '').trim().split(/\s+/)[0].toLowerCase().replace(/[^a-z0-9]/g, '');
}

/** node-pg sends JS arrays as PostgreSQL array literals; JSONB columns need JSON text. */
function jsonb(value, fallback = null) {
  const v = value ?? fallback;
  return JSON.stringify(v);
}

function normalizeUrlArray(value) {
  if (value == null) return [];
  if (Array.isArray(value)) {
    return value.filter((item) => item != null && String(item).trim()).map(String);
  }
  if (typeof value === 'string') {
    const s = value.trim();
    if (!s) return [];
    try {
      const parsed = JSON.parse(s);
      if (Array.isArray(parsed)) return parsed.map(String);
    } catch {
      if (s.startsWith('[') && s.endsWith(']')) {
        return s
          .slice(1, -1)
          .split(',')
          .map((u) => u.trim().replace(/^["']|["']$/g, ''))
          .filter(Boolean);
      }
    }
    return s.includes(',') ? s.split(',').map((u) => u.trim()).filter(Boolean) : [s];
  }
  return [];
}

/** All media IDs a model row references (cover, gallery, digitals, pdf, videos). */
function modelMediaIds(row) {
  if (!row) return [];
  return collectMediaIds(
    row.coverImage,
    row.gallery,
    row.digitals,
    row.pdfUrl,
    row.introVideoUrl,
    row.catwalkVideoUrl,
  );
}

/**
 * Best-effort: remove media files that are no longer referenced anywhere.
 * Runs after the model has been saved/deleted, so kept refs are protected by
 * the reference check. Never throws into the request path.
 */
async function reclaimMedia(candidateIds) {
  if (!candidateIds || !candidateIds.length) return;
  try {
    const deleted = await deleteUnreferencedMedia(query, candidateIds);
    if (deleted) console.log(`Freed ${deleted} orphaned media file(s).`);
  } catch (err) {
    console.error('Media cleanup failed:', err);
  }
}

// ============================================================
// TWIN MODEL EXTRAS
// Stored in a separate `model_extras` table so we never need to ALTER the
// (possibly non-owned) `models` table. Merged into model objects on read.
// ============================================================
const TWIN_FIELDS = [
  'twinName1', 'twinName2', 'instagram2',
  'height2', 'bust2', 'waist2', 'hips2', 'shoeSize2', 'hair2', 'eyes2',
];

function twinDataFromModel(m) {
  if (!m || !m.isTwin) return null;
  const data = { isTwin: true };
  for (const field of TWIN_FIELDS) data[field] = m[field] ?? null;
  return data;
}

/** Upsert (or clear) the twin extras row for a model. */
async function saveModelExtras(m) {
  const data = twinDataFromModel(m);
  if (!data) {
    await query('DELETE FROM model_extras WHERE model_id = $1', [m.id]);
    return;
  }
  await query(
    `INSERT INTO model_extras (model_id, data) VALUES ($1, $2)
     ON CONFLICT (model_id) DO UPDATE SET data = EXCLUDED.data`,
    [m.id, JSON.stringify(data)],
  );
}

async function loadModelExtras(ids) {
  const map = new Map();
  if (!ids.length) return map;
  const { rows } = await query(
    'SELECT model_id, data FROM model_extras WHERE model_id = ANY($1)',
    [ids],
  );
  for (const row of rows) {
    const data = typeof row.data === 'string' ? JSON.parse(row.data) : row.data;
    map.set(row.model_id, data || {});
  }
  return map;
}

function applyExtras(model, data) {
  if (!model) return model;
  if (!data || !data.isTwin) return { ...model, isTwin: false };
  const merged = { ...model, isTwin: true };
  for (const field of TWIN_FIELDS) merged[field] = data[field] ?? null;
  return merged;
}

/** Attach twin extras to a single model or array of models. */
async function attachExtras(models) {
  const list = Array.isArray(models) ? models : [models];
  const ids = list.filter(Boolean).map((m) => m.id);
  const map = await loadModelExtras(ids);
  const out = list.map((m) => (m ? applyExtras(m, map.get(m.id)) : m));
  return Array.isArray(models) ? out : out[0];
}

// ============================================================
// AUTH
// ============================================================
app.post('/api/auth/login', async (req, res) => {
  const { email: loginEmail, password } = req.body || {};
  const { rows } = await query('SELECT * FROM users WHERE email = $1', [loginEmail]);
  const user = rows[0];
  if (!user || !bcrypt.compareSync(password || '', user.passwordHash)) {
    return res.status(401).json({ error: 'Wrong email or password' });
  }
  const token = jwt.sign({ email: user.email }, JWT_SECRET, { expiresIn: '7d' });
  res.json({ token });
});

// ============================================================
// PUBLIC MODELS
// ============================================================
app.get('/api/models', async (req, res) => {
  const { category, branch } = req.query;
  let sql = 'SELECT * FROM models WHERE published = TRUE';
  const params = [];
  if (branch === 'men' || branch === 'women') {
    params.push(branch);
    sql += ` AND branch = $${params.length}`;
  }
  if (category !== undefined) {
    if (category === '') {
      sql += " AND (category = '' OR category IS NULL)";
    } else {
      params.push(category);
      sql += ` AND category = $${params.length}`;
    }
  } else if (branch === 'men' || branch === 'women') {
    // Women/Men grids never include Students' catalogue or Members (they have their own mixed pages).
    sql += " AND COALESCE(category, '') NOT IN ('students', 'members')";
  }
  sql += ' ORDER BY name';
  const { rows } = await query(sql, params);
  res.json(await attachExtras(rows.map(modelFromRow)));
});

app.get('/api/models/digitals/:path', async (req, res) => {
  const digitalsPath = req.params.path;
  if (!digitalsPath.endsWith('digitals') || digitalsPath.length <= 8) {
    return res.status(404).json({ error: 'Not found' });
  }
  const nameSlug = digitalsPath.slice(0, -8);
  const { rows } = await query('SELECT * FROM models WHERE published = TRUE');
  const model = rows
    .map(modelFromRow)
    .find((m) => digitalsNameSlug(m.name) === nameSlug);
  if (!model) return res.status(404).json({ error: 'Not found' });
  res.json(await attachExtras(model));
});

app.get('/api/models/:id', async (req, res) => {
  const { rows } = await query('SELECT * FROM models WHERE id = $1', [req.params.id]);
  const row = rows[0];
  if (!row) return res.status(404).json({ error: 'Not found' });
  res.json(await attachExtras(modelFromRow(row)));
});

// ============================================================
// PUBLIC CATEGORIES
// ============================================================
app.get('/api/categories', async (req, res) => {
  const { rows } = await query(
    'SELECT * FROM model_categories WHERE published = TRUE ORDER BY "sortOrder" ASC, name ASC',
  );
  res.json(rows.map(categoryFromRow));
});

// ============================================================
// ADMIN MODELS (auth required)
// ============================================================
app.get('/api/admin/models', requireAuth, async (req, res) => {
  const { rows } = await query('SELECT * FROM models ORDER BY name');
  res.json(await attachExtras(rows.map(modelFromRow)));
});

app.post('/api/admin/models', requireAuth, async (req, res) => {
  try {
    const m = req.body;
    const s = serializeModel(m);
    if (!s.id) {
      return res.status(400).json({ error: 'Model name is required.' });
    }
    const { rows: existing } = await query('SELECT id FROM models WHERE id = $1', [s.id]);
    if (existing.length) {
      return res.status(409).json({
        error: 'A model with this name already exists. Please choose a different name.',
      });
    }
    await query(`
      INSERT INTO models (id, name, branch, category, height, bust, waist, hips, "shoeSize",
        hair, eyes, city, "outOfTown", instagram, "coverImage", gallery, digitals,
        "pdfUrl", "introVideoUrl", "catwalkVideoUrl", published)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21)
    `, [
      s.id, s.name, s.branch, s.category, s.height, s.bust, s.waist, s.hips, s.shoeSize,
      s.hair, s.eyes, s.city, s.outOfTown, s.instagram, s.coverImage, s.gallery, s.digitals,
      s.pdfUrl, s.introVideoUrl, s.catwalkVideoUrl, s.published,
    ]);
    await saveModelExtras({ ...m, id: s.id });
    res.json({ ok: true });
    if (m.notifySubscribers !== false) {
      notifyNewModel({ ...m, id: s.id, name: s.name, published: s.published });
    }
  } catch (err) {
    console.error('POST /api/admin/models failed:', err);
    if (err?.code === '23505') {
      return res.status(409).json({
        error: 'A model with this name already exists. Please choose a different name.',
      });
    }
    res.status(500).json({ error: friendlyDbError(err, 'Failed to save model') });
  }
});

app.put('/api/admin/models/:id', requireAuth, async (req, res) => {
  try {
    const { rows: prevRows } = await query('SELECT * FROM models WHERE id = $1', [req.params.id]);
    const prev = prevRows[0];
    const oldMediaIds = modelMediaIds(prev);
    const m = { ...req.body, id: req.params.id };
    const s = serializeModel(m);
    await query(`
      UPDATE models SET name=$1, branch=$2, category=$3, height=$4, bust=$5,
        waist=$6, hips=$7, "shoeSize"=$8, hair=$9, eyes=$10,
        city=$11, "outOfTown"=$12, instagram=$13,
        "coverImage"=$14, gallery=$15, digitals=$16,
        "pdfUrl"=$17, "introVideoUrl"=$18, "catwalkVideoUrl"=$19,
        published=$20
      WHERE id=$21
    `, [
      s.name, s.branch, s.category, s.height, s.bust, s.waist, s.hips, s.shoeSize,
      s.hair, s.eyes, s.city, s.outOfTown, s.instagram, s.coverImage, s.gallery, s.digitals,
      s.pdfUrl, s.introVideoUrl, s.catwalkVideoUrl, s.published, s.id,
    ]);
    await saveModelExtras(m);
    res.json({ ok: true });
    // New-model subscriber emails are sent only on create (POST), not on update.
    reclaimMedia(oldMediaIds);
  } catch (err) {
    console.error('PUT /api/admin/models failed:', err);
    if (err?.code === '23505') {
      return res.status(409).json({
        error: 'A model with this name already exists. Please choose a different name.',
      });
    }
    res.status(500).json({ error: friendlyDbError(err, 'Failed to save model') });
  }
});

app.delete('/api/admin/models/:id', requireAuth, async (req, res) => {
  try {
    const { rows } = await query('SELECT * FROM models WHERE id = $1', [req.params.id]);
    const mediaIds = modelMediaIds(rows[0]);
    await query('DELETE FROM models WHERE id = $1', [req.params.id]);
    await query('DELETE FROM model_extras WHERE model_id = $1', [req.params.id]);
    res.json({ ok: true });
    reclaimMedia(mediaIds);
  } catch (err) {
    console.error('DELETE /api/admin/models failed:', err);
    res.status(500).json({ error: err.message || 'Failed to delete model' });
  }
});

// ============================================================
// ADMIN CATEGORIES (auth required)
// ============================================================
app.get('/api/admin/categories', requireAuth, async (req, res) => {
  const { rows } = await query(
    'SELECT * FROM model_categories ORDER BY "sortOrder" ASC, name ASC',
  );
  res.json(rows.map(categoryFromRow));
});

app.post('/api/admin/categories', requireAuth, async (req, res) => {
  const c = serializeCategory(req.body);
  await query(`
    INSERT INTO model_categories (id, name, "sortOrder", published)
    VALUES ($1, $2, $3, $4)
  `, [c.id, c.name, c.sortOrder, c.published]);
  res.json({ ok: true });
});

app.put('/api/admin/categories/:id', requireAuth, async (req, res) => {
  const c = serializeCategory({ ...req.body, id: req.params.id });
  await query(`
    UPDATE model_categories SET name=$1, "sortOrder"=$2, published=$3
    WHERE id=$4
  `, [c.name, c.sortOrder, c.published, c.id]);
  res.json({ ok: true });
});

app.delete('/api/admin/categories/:id', requireAuth, async (req, res) => {
  const id = req.params.id;
  if (id === 'students' || id === 'women' || id === 'men') {
    return res.status(400).json({ error: 'This category is reserved and cannot be deleted' });
  }
  const { rows } = await query('SELECT COUNT(*)::int AS c FROM models WHERE category = $1', [id]);
  const inUse = rows[0].c;
  if (inUse > 0) {
    return res.status(400).json({ error: `${inUse} model(s) still use this category` });
  }
  await query('DELETE FROM model_categories WHERE id = $1', [id]);
  res.json({ ok: true });
});

/** Turn raw Postgres / driver errors into admin-readable copy. */
function friendlyDbError(err, fallback = 'Something went wrong. Please try again.') {
  const code = err?.code;
  const msg = String(err?.message || '');
  if (code === '23505' || /duplicate key/i.test(msg) || /unique constraint/i.test(msg)) {
    if (/models_pkey/i.test(msg) || /models.*id/i.test(msg)) {
      return 'A model with this name already exists. Please choose a different name.';
    }
    return 'This value is already in use. Please choose a different one.';
  }
  if (code === '23503') {
    return 'This record is linked to other data and cannot be changed that way.';
  }
  if (code === '23502') {
    return 'A required field is missing.';
  }
  // Never leak raw SQL / constraint names to the admin UI when we have a fallback.
  if (/violates|constraint|relation |syntax error/i.test(msg)) {
    return fallback;
  }
  return msg.trim() || fallback;
}

function serializeCategory(c) {
  return {
    id: c.id,
    name: c.name,
    sortOrder: c.sortOrder ?? 0,
    published: !!c.published,
  };
}

function serializeModel(m) {
  return {
    id: m.id,
    name: m.name,
    branch: m.branch === 'men' ? 'men' : 'women',
    category: m.category || '',
    height: m.height ?? null,
    bust: m.bust ?? null,
    waist: m.waist ?? null,
    hips: m.hips ?? null,
    shoeSize: m.shoeSize ?? null,
    hair: m.hair ?? null,
    eyes: m.eyes ?? null,
    city: m.city ?? null,
    outOfTown: !!m.outOfTown,
    instagram: m.instagram ?? null,
    coverImage: normalizeMediaRef(m.coverImage),
    gallery: jsonb(normalizeMediaRefList(normalizeUrlArray(m.gallery))),
    digitals: jsonb(normalizeMediaRefList(normalizeUrlArray(m.digitals))),
    pdfUrl: normalizeMediaRef(m.pdfUrl),
    introVideoUrl: normalizeMediaRef(m.introVideoUrl),
    catwalkVideoUrl: normalizeMediaRef(m.catwalkVideoUrl),
    published: !!m.published,
  };
}

// ============================================================
// APPLICATION / BOOKING EXTRAS (dynamic field payloads)
// ============================================================
async function loadApplicationExtras(ids) {
  const map = new Map();
  if (!ids.length) return map;
  const { rows } = await query(
    'SELECT application_id, data FROM application_extras WHERE application_id = ANY($1)',
    [ids],
  );
  for (const row of rows) map.set(row.application_id, row.data);
  return map;
}

async function saveApplicationExtras(applicationId, data) {
  await query(
    `INSERT INTO application_extras (application_id, data) VALUES ($1, $2)
     ON CONFLICT (application_id) DO UPDATE SET data = EXCLUDED.data`,
    [applicationId, JSON.stringify(data || {})],
  );
}

async function loadBookingExtras(ids) {
  const map = new Map();
  if (!ids.length) return map;
  const { rows } = await query(
    'SELECT booking_id, data FROM booking_extras WHERE booking_id = ANY($1)',
    [ids],
  );
  for (const row of rows) map.set(row.booking_id, row.data);
  return map;
}

async function saveBookingExtras(bookingId, data) {
  await query(
    `INSERT INTO booking_extras (booking_id, data) VALUES ($1, $2)
     ON CONFLICT (booking_id) DO UPDATE SET data = EXCLUDED.data`,
    [bookingId, JSON.stringify(data || {})],
  );
}

// ============================================================
// SITE FORMS — public config + admin edit
// ============================================================
const SITE_FORM_IDS = new Set(['become-a-model', 'book-a-model']);

async function getSiteForm(id) {
  const { rows } = await query('SELECT * FROM site_forms WHERE id = $1', [id]);
  return siteFormFromRow(rows[0]);
}

app.get('/api/forms/:id', async (req, res) => {
  if (!SITE_FORM_IDS.has(req.params.id)) {
    return res.status(404).json({ error: 'Form not found' });
  }
  const form = await getSiteForm(req.params.id);
  if (!form) return res.status(404).json({ error: 'Form not found' });
  res.json(form);
});

app.get('/api/admin/forms/:id', requireAuth, async (req, res) => {
  if (!SITE_FORM_IDS.has(req.params.id)) {
    return res.status(404).json({ error: 'Form not found' });
  }
  const form = await getSiteForm(req.params.id);
  if (!form) return res.status(404).json({ error: 'Form not found' });
  res.json(form);
});

app.put('/api/admin/forms/:id', requireAuth, async (req, res) => {
  if (!SITE_FORM_IDS.has(req.params.id)) {
    return res.status(404).json({ error: 'Form not found' });
  }
  const body = req.body || {};
  const rules = Array.isArray(body.rules) ? body.rules : [];
  const formFields = normalizeFormFields(body.formFields);
  const submitLabel = (body.submitLabel || 'Submit').toString().trim() || 'Submit';
  await query(
    `INSERT INTO site_forms (id, rules, "formFields", "submitLabel", "updatedAt")
     VALUES ($1, $2, $3, $4, NOW())
     ON CONFLICT (id) DO UPDATE SET
       rules = EXCLUDED.rules,
       "formFields" = EXCLUDED."formFields",
       "submitLabel" = EXCLUDED."submitLabel",
       "updatedAt" = NOW()`,
    [req.params.id, JSON.stringify(rules), JSON.stringify(formFields), submitLabel],
  );
  res.json({ ok: true });
});

// ============================================================
// APPLICATIONS (become a model) — public, multipart with dynamic fields
// ============================================================
const applicationUpload = upload.any();

app.post('/api/applications', applicationUpload, async (req, res) => {
  const b = req.body || {};
  const files = Array.isArray(req.files) ? req.files : [];
  const data = { ...b };
  delete data.modelId;

  // applications.firstName and applications.email are NOT NULL. If the form was
  // edited in the admin and these field ids are missing, fall back to the other
  // submitted values instead of crashing the insert.
  const applicantName = firstText(
    data.firstName,
    data.name,
    data.fullName,
    data.clientName,
  );
  const applicantEmailValue = firstText(data.email, email.extractEmail(data));
  if (!applicantName && !applicantEmailValue && !firstText(data.phone, data.instagram)) {
    return res.status(400).json({ error: 'Please fill in your name and contact details.' });
  }

  for (const file of files) {
    if (file?.fieldname) {
      data[file.fieldname] = await storeFile(query, file);
    }
  }

  const { rows } = await query(`
    INSERT INTO applications ("firstName", "lastName", "dateOfBirth", email, phone,
      instagram, height, "fullShotUrl", "halfShotUrl", "closeupShotUrl", "profileShotUrl")
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
    RETURNING id
  `, [
    applicantName || 'Unknown',
    data.lastName || null,
    data.dateOfBirth || null,
    applicantEmailValue,
    data.phone || null,
    data.instagram || null,
    data.height ? Number(data.height) : null,
    data.fullShot || null,
    data.halfShot || null,
    data.closeupShot || null,
    data.profileShot || null,
  ]);
  await saveApplicationExtras(rows[0].id, data);
  res.json({ ok: true });
  email.sendApplicationNotification({
    ...data,
    firstName: data.firstName || applicantName,
    email: data.email || applicantEmailValue,
  }).catch((err) =>
    console.error('[email] application notification failed:', err),
  );
  const applicantEmail = email.extractEmail(data);
  if (applicantEmail) {
    const name = [data.firstName, data.lastName].filter(Boolean).join(' ');
    email.sendFormConfirmation(applicantEmail, {
      kind: 'application',
      title: 'model application',
      name,
    }).catch((err) => console.error('[email] application confirmation failed:', err));
  }
});

app.get('/api/admin/applications', requireAuth, async (req, res) => {
  const { rows } = await query('SELECT * FROM applications ORDER BY "createdAt" DESC');
  const extras = await loadApplicationExtras(rows.map((row) => row.id));
  res.json(rows.map((row) => applicationFromRow(row, extras.get(row.id))));
});

// ============================================================
// BOOKINGS — public JSON with dynamic fields
// ============================================================
function firstText(...values) {
  for (const value of values) {
    if (value == null) continue;
    const text = String(value).trim();
    if (text) return text;
  }
  return '';
}

app.post('/api/bookings', async (req, res) => {
  try {
    const b = req.body || {};
    const data = { ...(b.data && typeof b.data === 'object' ? b.data : b) };
    if (b.modelId) data.modelId = b.modelId;

    // bookings.clientName / email are NOT NULL. Custom /book forms often drop
    // those original field ids, so fall back rather than inserting null (which
    // crashed the async handler and surfaced as nginx 502).
    const clientName = firstText(
      data.clientName,
      data.name,
      data.fullName,
      [data.firstName, data.lastName].filter(Boolean).join(' '),
      data.company,
    );
    const clientEmail = firstText(data.email, email.extractEmail(data));

    const { rows } = await query(`
      INSERT INTO bookings ("modelId", "clientName", company, email, phone,
        "jobType", dates, location, budget, message)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
      RETURNING id
    `, [
      data.modelId || null,
      clientName,
      data.company || null,
      clientEmail,
      data.phone || null,
      data.jobType || null,
      combinedBookingDates(data),
      data.location || null,
      data.budget || null,
      data.message || null,
    ]);
    await saveBookingExtras(rows[0].id, data);
    res.json({ ok: true });

    const form = await getSiteForm('book-a-model').catch(() => null);
    email.sendBookingNotification(data, form?.formFields, clientName).catch((err) =>
      console.error('[email] booking notification failed:', err),
    );
    if (clientEmail) {
      email.sendFormConfirmation(clientEmail, {
        kind: 'booking',
        title: 'booking enquiry',
        name: clientName,
      }).catch((err) => console.error('[email] booking confirmation failed:', err));
    }
  } catch (err) {
    console.error('Booking submit failed:', err);
    if (!res.headersSent) {
      res.status(500).json({ error: 'Could not submit booking. Please try again.' });
    }
  }
});

app.get('/api/admin/bookings', requireAuth, async (req, res) => {
  const { rows } = await query('SELECT * FROM bookings ORDER BY "createdAt" DESC');
  const extras = await loadBookingExtras(rows.map((row) => row.id));
  res.json(rows.map((row) => bookingFromRow(row, extras.get(row.id))));
});

// ============================================================
// SERVICES — public + admin
// ============================================================
app.get('/api/services', async (req, res) => {
  const { rows } = await query(
    'SELECT * FROM service_items WHERE published = TRUE ORDER BY "sortOrder" ASC, title ASC',
  );
  res.json(rows.map(serviceFromRow));
});

app.get('/api/services/:id', async (req, res) => {
  const { rows } = await query(
    'SELECT * FROM service_items WHERE id = $1 AND published = TRUE',
    [req.params.id],
  );
  const row = rows[0];
  if (!row || !row.formEnabled) return res.status(404).json({ error: 'Not found' });
  res.json(serviceFromRow(row));
});

app.post('/api/service-submissions', async (req, res) => {
  const { serviceId, data } = req.body || {};
  const { rows } = await query('SELECT * FROM service_items WHERE id = $1', [serviceId]);
  const service = rows[0];
  if (!service || !service.formEnabled) return res.status(400).json({ error: 'Invalid service' });
  const payload = data && typeof data === 'object' ? data : {};
  const serviceObj = serviceFromRow(service);
  await query(`
    INSERT INTO service_submissions ("serviceId", "serviceTitle", data)
    VALUES ($1, $2, $3)
  `, [serviceId, service.formTitle || service.title, jsonb(payload, {})]);
  res.json({ ok: true });

  email.sendServiceSubmissionNotification(serviceObj, payload).catch((err) =>
    console.error('[email] service submission notification failed:', err),
  );
  const userEmail = email.extractEmail(payload);
  if (userEmail) {
    const name =
      payload.name ||
      payload.fullName ||
      [payload.firstName, payload.lastName].filter(Boolean).join(' ') ||
      '';
    email.sendFormConfirmation(userEmail, {
      kind: 'service',
      title: service.formTitle || service.title || 'request',
      name,
    }).catch((err) => console.error('[email] service confirmation failed:', err));
  }
});

app.get('/api/admin/services', requireAuth, async (req, res) => {
  const { rows } = await query(
    'SELECT * FROM service_items ORDER BY "sortOrder" ASC, title ASC',
  );
  res.json(rows.map(serviceFromRow));
});

app.post('/api/admin/services', requireAuth, async (req, res) => {
  const s = serializeService(req.body);
  await query(`
    INSERT INTO service_items (id, type, title, subtitle, badge, description, "ctaLabel", "ctaUrl",
      "sortOrder", published, "formEnabled", "formTitle", "backgroundImage", "formFields")
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
  `, [
    s.id, s.type, s.title, s.subtitle, s.badge, s.description, s.ctaLabel, s.ctaUrl,
    s.sortOrder, s.published, s.formEnabled, s.formTitle, s.backgroundImage, s.formFields,
  ]);
  res.json({ ok: true });
});

app.put('/api/admin/services/:id', requireAuth, async (req, res) => {
  const s = serializeService({ ...req.body, id: req.params.id });
  await query(`
    UPDATE service_items SET type=$1, title=$2, subtitle=$3, badge=$4,
      description=$5, "ctaLabel"=$6, "ctaUrl"=$7,
      "sortOrder"=$8, published=$9, "formEnabled"=$10,
      "formTitle"=$11, "backgroundImage"=$12, "formFields"=$13
    WHERE id=$14
  `, [
    s.type, s.title, s.subtitle, s.badge, s.description, s.ctaLabel, s.ctaUrl,
    s.sortOrder, s.published, s.formEnabled, s.formTitle, s.backgroundImage, s.formFields,
    s.id,
  ]);
  res.json({ ok: true });
});

app.delete('/api/admin/services/:id', requireAuth, async (req, res) => {
  const id = req.params.id;
  await query('DELETE FROM service_items WHERE id = $1', [id]);
  await query('DELETE FROM service_submissions WHERE "serviceId" = $1', [id]);
  res.json({ ok: true });
});

app.get('/api/admin/service-submissions', requireAuth, async (req, res) => {
  const { rows } = await query('SELECT * FROM service_submissions ORDER BY "createdAt" DESC');
  res.json(rows.map(submissionFromRow));
});

// ============================================================
// CUSTOM FORMS — public pages + admin CRUD + submissions
// ============================================================
function normalizeFormSlug(raw) {
  return String(raw || '')
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/(^-|-$)/g, '')
    .slice(0, 64);
}

function serializeCustomForm(body, fallbackId) {
  const id = normalizeFormSlug(body?.id || fallbackId);
  const title = (body?.title || '').toString().trim();
  const rules = Array.isArray(body?.rules) ? body.rules : [];
  const formFields = normalizeFormFields(body?.formFields);
  const submitLabel = (body?.submitLabel || 'Submit').toString().trim() || 'Submit';
  return {
    id,
    title,
    showInMenu: !!body?.showInMenu,
    published: body?.published !== false,
    sortOrder: Number.isFinite(Number(body?.sortOrder)) ? Number(body.sortOrder) : 0,
    rules: jsonb(rules, []),
    formFields: jsonb(formFields, []),
    submitLabel,
  };
}

app.get('/api/custom-forms', async (_req, res) => {
  const { rows } = await query(
    `SELECT id, title, "showInMenu", "sortOrder"
     FROM custom_forms
     WHERE published = TRUE
     ORDER BY "sortOrder" ASC, title ASC`,
  );
  res.json(rows.map((row) => ({
    id: row.id,
    title: row.title,
    showInMenu: !!row.showInMenu,
    sortOrder: row.sortOrder ?? 0,
  })));
});

app.get('/api/custom-forms/:id', async (req, res) => {
  const { rows } = await query(
    'SELECT * FROM custom_forms WHERE id = $1 AND published = TRUE',
    [req.params.id],
  );
  const form = customFormFromRow(rows[0]);
  if (!form) return res.status(404).json({ error: 'Form not found' });
  res.json(form);
});

const customFormUpload = upload.any();

app.post('/api/custom-forms/:id/submit', customFormUpload, async (req, res) => {
  try {
    const { rows } = await query(
      'SELECT * FROM custom_forms WHERE id = $1 AND published = TRUE',
      [req.params.id],
    );
    const form = customFormFromRow(rows[0]);
    if (!form) return res.status(404).json({ error: 'Form not found' });

    const b = req.body || {};
    const files = Array.isArray(req.files) ? req.files : [];
    const data = { ...b };
    for (const file of files) {
      if (file?.fieldname) {
        data[file.fieldname] = await storeFile(query, file);
      }
    }

    await query(
      `INSERT INTO custom_form_submissions ("formId", "formTitle", data)
       VALUES ($1, $2, $3)`,
      [form.id, form.title, jsonb(data, {})],
    );
    res.json({ ok: true });

    email.sendCustomFormNotification(form, data).catch((err) =>
      console.error('[email] custom form notification failed:', err),
    );
    const userEmail = email.extractEmail(data);
    if (userEmail) {
      const name =
        data.name ||
        data.fullName ||
        data.clientName ||
        [data.firstName, data.lastName].filter(Boolean).join(' ') ||
        '';
      email.sendFormConfirmation(userEmail, {
        kind: 'form',
        title: form.title || 'form',
        name,
      }).catch((err) => console.error('[email] custom form confirmation failed:', err));
    }
  } catch (err) {
    console.error('Custom form submit failed:', err);
    if (!res.headersSent) {
      res.status(500).json({ error: 'Could not submit form. Please try again.' });
    }
  }
});

app.get('/api/admin/custom-forms', requireAuth, async (_req, res) => {
  const { rows } = await query(
    'SELECT * FROM custom_forms ORDER BY "sortOrder" ASC, title ASC',
  );
  res.json(rows.map(customFormFromRow));
});

app.post('/api/admin/custom-forms', requireAuth, async (req, res) => {
  const s = serializeCustomForm(req.body);
  if (!s.id || s.id.length < 2) {
    return res.status(400).json({ error: 'Please choose a URL of at least 2 characters.' });
  }
  if (!s.title) {
    return res.status(400).json({ error: 'Title is required.' });
  }
  try {
    await query(
      `INSERT INTO custom_forms (id, title, "showInMenu", published, "sortOrder",
        rules, "formFields", "submitLabel")
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [s.id, s.title, s.showInMenu, s.published, s.sortOrder, s.rules, s.formFields, s.submitLabel],
    );
  } catch (err) {
    if (err?.code === '23505') {
      return res.status(409).json({ error: 'That URL is already used by another form.' });
    }
    throw err;
  }
  res.json({ ok: true, id: s.id });
});

app.put('/api/admin/custom-forms/:id', requireAuth, async (req, res) => {
  const oldId = req.params.id;
  const s = serializeCustomForm(req.body, oldId);
  if (!s.id || s.id.length < 2) {
    return res.status(400).json({ error: 'Please choose a URL of at least 2 characters.' });
  }
  if (!s.title) {
    return res.status(400).json({ error: 'Title is required.' });
  }
  const { rows: existing } = await query('SELECT id FROM custom_forms WHERE id = $1', [oldId]);
  if (!existing[0]) return res.status(404).json({ error: 'Form not found' });
  try {
    await query(
      `UPDATE custom_forms SET id=$1, title=$2, "showInMenu"=$3, published=$4,
        "sortOrder"=$5, rules=$6, "formFields"=$7, "submitLabel"=$8, "updatedAt"=NOW()
       WHERE id=$9`,
      [s.id, s.title, s.showInMenu, s.published, s.sortOrder, s.rules, s.formFields, s.submitLabel, oldId],
    );
  } catch (err) {
    if (err?.code === '23505') {
      return res.status(409).json({ error: 'That URL is already used by another form.' });
    }
    throw err;
  }
  res.json({ ok: true, id: s.id });
});

app.delete('/api/admin/custom-forms/:id', requireAuth, async (req, res) => {
  await query('DELETE FROM custom_forms WHERE id = $1', [req.params.id]);
  res.json({ ok: true });
});

app.get('/api/admin/custom-form-submissions', requireAuth, async (req, res) => {
  const formId = (req.query?.formId || '').toString().trim();
  const params = [];
  let sql = 'SELECT * FROM custom_form_submissions';
  if (formId) {
    params.push(formId);
    sql += ' WHERE "formId" = $1';
  }
  sql += ' ORDER BY "createdAt" DESC';
  const { rows } = await query(sql, params);
  res.json(rows.map(submissionFromRow));
});

// ============================================================
// NEWSLETTER — public subscribe/unsubscribe + admin management
// ============================================================
app.post('/api/newsletter/subscribe', async (req, res) => {
  try {
    const raw = (req.body?.email || '').trim().toLowerCase();
    if (!EMAIL_RE.test(raw)) {
      return res.status(400).json({ error: 'Please enter a valid email address' });
    }
    const topic = (req.body?.topic || 'models').toString().trim().toLowerCase();
    if (!SUBSCRIBER_TOPICS.has(topic)) {
      return res.status(400).json({ error: 'Invalid subscription topic' });
    }
    const source = (req.body?.source || 'footer').slice(0, 48);
    const { rows } = await query(
      'SELECT * FROM newsletter_subscriptions WHERE email = $1 AND topic = $2',
      [raw, topic],
    );
    const existing = rows[0];

    if (existing) {
      if (!existing.active) {
        await query(
          'UPDATE newsletter_subscriptions SET active = TRUE, "subscribedAt" = NOW(), source = $2 WHERE id = $1',
          [existing.id, source],
        );
        email.sendWelcome(raw, existing.unsubscribeToken, topic).catch((err) =>
          console.error('[email] welcome resubscribe failed:', err),
        );
      }
      return res.json({ ok: true });
    }

    const token = email.generateToken();
    await query(
      'INSERT INTO newsletter_subscriptions (email, topic, "unsubscribeToken", source) VALUES ($1, $2, $3, $4)',
      [raw, topic, token, source],
    );
    email.sendWelcome(raw, token, topic).catch((err) =>
      console.error('[email] welcome failed:', err),
    );
    res.json({ ok: true });
  } catch (err) {
    console.error('[newsletter] subscribe failed:', err);
    res.status(500).json({ error: 'Subscription failed' });
  }
});

app.post('/api/newsletter/unsubscribe', async (req, res) => {
  const token = (req.body?.token || '').trim();
  if (!token) return res.status(400).json({ error: 'Invalid unsubscribe link' });
  const { rows } = await query(
    'SELECT * FROM newsletter_subscriptions WHERE "unsubscribeToken" = $1',
    [token],
  );
  const row = rows[0];
  if (!row) return res.status(404).json({ error: 'Subscription not found' });
  await query('UPDATE newsletter_subscriptions SET active = FALSE WHERE id = $1', [row.id]);
  res.json({ ok: true, email: row.email, topic: subscriberTopic(row) });
});

app.get('/api/admin/subscribers', requireAuth, async (req, res) => {
  const topic = (req.query?.topic || '').toString().trim().toLowerCase();
  const params = [];
  let sql = 'SELECT * FROM newsletter_subscriptions WHERE active = TRUE';
  if (SUBSCRIBER_TOPICS.has(topic)) {
    params.push(topic);
    sql += ' AND topic = $1';
  }
  sql += ' ORDER BY "subscribedAt" DESC';
  const { rows } = await query(sql, params);
  res.json(rows.map(subscriberFromRow));
});

app.post('/api/admin/subscribers/import', requireAuth, async (req, res) => {
  try {
    const topic = (req.body?.topic || 'models').toString().trim().toLowerCase();
    if (!SUBSCRIBER_TOPICS.has(topic)) {
      return res.status(400).json({ error: 'Invalid subscription topic' });
    }
    const { emails, invalid } = parseEmailList(req.body?.emails ?? req.body?.text ?? '');
    if (!emails.length) {
      return res.status(400).json({ error: 'No valid email addresses found' });
    }
    if (emails.length > MAX_SUBSCRIBER_IMPORT) {
      return res.status(400).json({
        error: `Too many emails (max ${MAX_SUBSCRIBER_IMPORT} per import)`,
      });
    }

    let added = 0;
    let reactivated = 0;
    let skipped = 0;
    for (const address of emails) {
      const { rows } = await query(
        'SELECT * FROM newsletter_subscriptions WHERE email = $1 AND topic = $2',
        [address, topic],
      );
      const existing = rows[0];
      if (existing) {
        if (existing.active) {
          skipped += 1;
          continue;
        }
        await query(
          'UPDATE newsletter_subscriptions SET active = TRUE, "subscribedAt" = NOW(), source = $2 WHERE id = $1',
          [existing.id, 'admin-import'],
        );
        reactivated += 1;
        continue;
      }
      await query(
        'INSERT INTO newsletter_subscriptions (email, topic, "unsubscribeToken", source) VALUES ($1, $2, $3, $4)',
        [address, topic, email.generateToken(), 'admin-import'],
      );
      added += 1;
    }

    res.json({
      ok: true,
      topic,
      added,
      reactivated,
      skipped,
      invalid: invalid.length,
      total: emails.length,
    });
  } catch (err) {
    console.error('[newsletter] import failed:', err);
    res.status(500).json({ error: 'Import failed' });
  }
});

app.delete('/api/admin/subscribers/:id', requireAuth, async (req, res) => {
  await query('UPDATE newsletter_subscriptions SET active = FALSE WHERE id = $1', [req.params.id]);
  res.json({ ok: true });
});

app.post('/api/admin/newsletter/send', requireAuth, async (req, res) => {
  const subject = (req.body?.subject || '').trim();
  const message = (req.body?.message || '').trim();
  const topic = (req.body?.topic || '').toString().trim().toLowerCase();
  if (topic && !SUBSCRIBER_TOPICS.has(topic)) {
    return res.status(400).json({ error: 'Invalid subscription topic' });
  }
  if (!subject) return res.status(400).json({ error: 'Subject is required' });
  if (!message) return res.status(400).json({ error: 'Message is required' });

  let subs = await activeSubscribers(topic || null);
  if (!topic) subs = uniqueSubscribersByEmail(subs);
  if (!subs.length) return res.status(400).json({ error: 'No active subscribers' });

  try {
    const result = await email.notifySubscribers(subs, (sub) =>
      email.sendBroadcast(sub.email, sub.unsubscribeToken, subject, message),
    );
    res.json({ ok: true, ...result });
  } catch (err) {
    console.error('[email] broadcast failed:', err);
    res.status(500).json({ error: 'Failed to send newsletter' });
  }
});

app.get('/api/admin/email-status', requireAuth, async (req, res) => {
  const info = await email.verifyInfoSmtp();
  res.json({
    configured: email.isConfigured('bookings'),
    infoConfigured: email.isConfigured('info'),
    infoSmtp: info,
    siteUrl: email.siteUrl(),
  });
});

app.post('/api/admin/upload', requireAuth, upload.single('image'), async (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'No file uploaded' });
  try {
    const url = await storeFile(query, req.file);
    res.json({ url });
  } catch (err) {
    console.error('Upload failed:', err);
    res.status(500).json({ error: err.message || 'Upload failed' });
  }
});

app.post('/api/admin/upload-file', requireAuth, upload.single('file'), async (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'No file uploaded' });
  try {
    const url = await storeFile(query, req.file);
    res.json({ url });
  } catch (err) {
    console.error('Upload failed:', err);
    res.status(500).json({ error: err.message || 'Upload failed' });
  }
});

app.post('/api/admin/upload-video', requireAuth, uploadVideo.single('video'), async (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'No file uploaded' });
  try {
    const url = await storeFile(query, req.file);
    res.json({ url });
  } catch (err) {
    console.error('Upload failed:', err);
    res.status(500).json({ error: err.message || 'Upload failed' });
  }
});

app.use((err, req, res, next) => {
  if (err instanceof multer.MulterError) {
    let message = err.message;
    if (err.code === 'LIMIT_FILE_SIZE') {
      message = err.field === 'video'
        ? 'Video is too large. Try a smaller video (max 100 MB).'
        : 'File is too large. Try a smaller image (max 25 MB).';
    }
    return res.status(400).json({ error: message });
  }
  if (err) {
    console.error('Unhandled request error:', err);
    return res.status(500).json({ error: err.message || 'Server error' });
  }
  next();
});

function serializeService(s) {
  const formEnabled = !!s.formEnabled;
  return {
    id: s.id,
    type: s.type,
    title: s.title,
    subtitle: s.subtitle ?? null,
    badge: s.badge ?? null,
    description: s.description ?? null,
    ctaLabel: s.ctaLabel || (formEnabled ? 'Submit' : null),
    ctaUrl: formEnabled && s.id ? `/services/${s.id}/book` : (s.ctaUrl ?? null),
    sortOrder: s.sortOrder ?? 0,
    published: !!s.published,
    formEnabled,
    formTitle: s.formTitle ?? null,
    backgroundImage: normalizeMediaRef(s.backgroundImage),
    formFields: jsonb(normalizeFormFields(s.formFields), []),
  };
}

// ============================================================
// OPTIONAL: serve the built Angular frontend (production mode).
// ============================================================
const frontendDist = path.join(__dirname, '..', 'dist', 'ille-angular', 'browser');
if (fs.existsSync(frontendDist)) {
  // Hashed bundles (main-XXXX.js) never change -> cache for a year; index.html always revalidates.
  app.use(express.static(frontendDist, {
    maxAge: '1y',
    immutable: true,
    setHeaders: (res, filePath) => {
      if (filePath.endsWith('.html')) res.setHeader('Cache-Control', 'no-cache');
      else if (!/[.-][A-Z0-9]{8,}\.(js|css)$/.test(filePath)) res.setHeader('Cache-Control', 'public, max-age=604800');
    },
  }));
  app.get(/^\/(?!api).*/, (req, res) => {
    res.setHeader('Cache-Control', 'no-cache');
    res.sendFile(path.join(frontendDist, 'index.html'));
  });
  console.log('Serving built frontend from', frontendDist);
}

async function main() {
  await initDb();
  app.listen(PORT, () => {
    console.log(`ille API running on http://localhost:${PORT}`);
  });
}

main().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
