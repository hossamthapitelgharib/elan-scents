/* Élan Scents — authenticated data provider for editor tools.
   Uses the attached admin session and Supabase service role only on the server. */
const crypto = require('node:crypto');
const { getContext, requireRoles } = require('../api/_auth');

function reply(res, status, body) {
  res.status(status).setHeader('Content-Type', 'application/json; charset=utf-8').setHeader('Cache-Control', 'no-store').json(body);
}

function bodyOf(req) {
  const b = req.body;
  return b && typeof b === 'object' && !Array.isArray(b) ? b : {};
}

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (!value || typeof value !== 'object') return value;
  return Object.keys(value).sort().reduce((out, key) => { out[key] = canonical(value[key]); return out; }, {});
}

function same(a, b) { return JSON.stringify(canonical(a)) === JSON.stringify(canonical(b)); }

function libraryRevision(archive, savedElements) {
  const stable = {
    archive: archive.slice().sort((a, b) => String(a.id).localeCompare(String(b.id))),
    savedElements: savedElements.slice().sort((a, b) => String(a.id).localeCompare(String(b.id)))
  };
  return crypto.createHash('sha256').update(JSON.stringify(stable)).digest('hex');
}

async function sb(ctx, table, query, method = 'GET', payload, prefer) {
  const url = ctx.supabaseUrl + '/rest/v1/' + table + (query || '');
  const r = await fetch(url, {
    method,
    headers: {
      apikey: ctx.serviceRoleKey,
      Authorization: 'Bearer ' + ctx.serviceRoleKey,
      Accept: 'application/json',
      ...(payload === undefined ? {} : { 'Content-Type': 'application/json', Prefer: prefer || 'return=representation' })
    },
    body: payload === undefined ? undefined : JSON.stringify(payload)
  });
  let data = null;
  try { data = await r.json(); } catch (_) { /* empty */ }
  if (!r.ok) throw Object.assign(new Error('supabase_request_failed'), { status: 502, detail: data });
  return data;
}

/* Option lists and perfume lookups for the creation panels live in editor-catalog.js:
   every filter of the approved panels is applied against the real catalogue tables. */
const { options, perfumes } = require('./editor-catalog.js')(sb);


async function library(ctx) {
  const [media, archive, saved] = await Promise.all([
    sb(ctx, 'media_library', '?select=id,file_url,file_type,title,category,source,alt_text,created_at&order=created_at.desc,id.asc&limit=1000'),
    sb(ctx, 'editor_archive', '?select=id,element_id,kind,name,payload,archived_reason,archived_at&order=archived_at.desc,id.asc&limit=1000'),
    sb(ctx, 'editor_saved_elements', '?select=id,name,kind,category,payload,created_at&order=created_at.desc,id.asc&limit=1000')
  ]);
  const result = {
    media: media.map((m) => ({ id: m.id, name: m.title || m.alt_text || m.id, src: m.file_url, type: m.file_type || 'image', category: m.category || 'general', source: m.source || null, created_at: m.created_at || null })),
    archive,
    savedElements: saved
  };
  // Media uploads are persisted independently; the revision guards archive and saved-element edits.
  result.revision = libraryRevision(result.archive, result.savedElements);
  return result;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
function objectPayload(value, fallback) {
  const payload = value && typeof value === 'object' && !Array.isArray(value) ? value : fallback;
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw Object.assign(new Error('invalid_library_payload'), { status: 400 });
  if (JSON.stringify(payload).length > 800000) throw Object.assign(new Error('library_too_large'), { status: 400 });
  return payload;
}
function bounded(value, fallback, max) { return String(value == null ? fallback : value).trim().slice(0, max); }

const CATALOG_ENTITIES = {
  brand: { table: 'brands', conflict: 'slug', columns: 'id,name,slug', unique: 'slug' },
  store: { table: 'stores', conflict: 'slug', columns: 'id,name,slug,status', unique: 'slug' },
  occasion: { table: 'occasions', conflict: 'name', columns: 'id,name', unique: 'name' },
  note: { table: 'aromatic_notes', conflict: 'name', columns: 'id,name', unique: 'name' }
};
function canonicalName(value) { return String(value || '').normalize('NFKC').trim().replace(/\s+/g, ' ').toLocaleLowerCase(); }
function catalogSlug(name) {
  const slug = name.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLocaleLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '').slice(0, 72);
  return slug || ('catalog-' + crypto.createHash('sha256').update(canonicalName(name)).digest('hex').slice(0, 16));
}
/* What the editor itself creates is remembered (editor_created_records) together with the editor session that created it (one open editor tab; the page sends its
   id). Owner, 14 Nov 2026: a SAVE makes everything its session created permanent (cleanup.keep), and leaving WITHOUT a save removes what the session created
   (cleanup.discard); only a session that never said goodbye is swept, after 3 days (cleanup.run). Best effort: if remembering fails the record simply stays
   unremembered, which means it is never cleaned up, never lost. */
function sessionOf(input) { const v = input && input.session; return typeof v === 'string' && UUID.test(v) ? v.toLowerCase() : null; }
async function remember(ctx, kind, id, session) {
  if (typeof id !== 'string' || !UUID.test(id)) return;
  try { await sb(ctx, 'editor_created_records', '?on_conflict=kind,record_id', 'POST', [{ kind, record_id: id, session_id: session || null }], 'resolution=ignore-duplicates,return=minimal'); } catch (_) { /* untracked is safe */ }
}

/* Every smart-section id (block ref) that a design uses, on any page. Walks the whole file so a new place for blocks cannot hide a section from it. */
function smartRefsOf(design) {
  const refs = new Set();
  (function walk(node, depth) {
    if (!node || typeof node !== 'object' || depth > 12) return;
    if (Array.isArray(node)) { node.forEach((x) => walk(x, depth + 1)); return; }
    if (node.type === 'smart' && typeof node.ref === 'string') refs.add(node.ref);
    Object.keys(node).forEach((k) => walk(node[k], depth + 1));
  })(design, 0);
  return Array.from(refs);
}

/* The sections the SAVED page uses: the keep list for every cleanup. It comes from the design file on the branch, never from the browser. If that file cannot
   be read or is not a design, null: nothing may run, because an empty or unknown list must never look like «the page uses nothing». */
async function savedRefs() {
  let text = null;
  try { text = await require('./editor.js').internals.currentDesignText(); } catch (_) { text = null; }
  let design = null;
  try { design = typeof text === 'string' && text.trim() ? JSON.parse(text) : null; } catch (_) { design = null; }
  if (!design || typeof design !== 'object' || Array.isArray(design) || !Number.isInteger(design.version)) return null;
  return smartRefsOf(design);
}
/* Abandoned sessions (a crash, a dead battery): what the editor created more than 3 days ago and the saved page does not use. See
   supabase/migrations/*_editor_cleanup_by_session.sql for what is and is not touched. */
async function cleanupSweep(ctx) {
  const refs = await savedRefs();
  if (!refs) return { ok: true, skipped: 'design_unreadable' };
  const removed = await sb(ctx, 'rpc/editor_cleanup_unsaved', '', 'POST', { p_keep_refs: refs });
  return { ok: true, removed };
}
/* A save went through: whatever this session created is permanent, used by the page or not. Nothing removes it afterwards. */
async function cleanupKeep(ctx, input) {
  const session = sessionOf(input);
  if (!session) throw Object.assign(new Error('invalid_session'), { status: 400 });
  const kept = await sb(ctx, 'rpc/editor_keep_created', '', 'POST', { p_session: session });
  return { ok: true, kept: Number.isInteger(kept) ? kept : null };
}
/* The owner leaves (the exit button, closing the browser or the tab) without saving: what this session created and never saved is removed. */
async function cleanupDiscard(ctx, input) {
  const session = sessionOf(input);
  if (!session) throw Object.assign(new Error('invalid_session'), { status: 400 });
  /* Most sessions made nothing, or saved it: ask the cheap question first, so leaving the editor does not read the design from GitHub for nothing. */
  const mine = await sb(ctx, 'editor_created_records', '?select=record_id&session_id=eq.' + session + '&limit=1');
  if (!Array.isArray(mine) || !mine.length) return { ok: true, removed: { sections: 0, brands: 0, occasions: 0, notes: 0 } };
  const refs = await savedRefs();
  if (!refs) return { ok: true, skipped: 'design_unreadable' };
  const removed = await sb(ctx, 'rpc/editor_cleanup_unsaved', '', 'POST', { p_keep_refs: refs, p_session: session });
  return { ok: true, removed };
}

async function createCatalogRecord(ctx, input) {
  const kind = String(input && input.kind || '');
  const spec = CATALOG_ENTITIES[kind];
  if (!spec) throw Object.assign(new Error('invalid_catalog_entity_type'), { status: 400 });
  if (typeof (input && input.name) !== 'string' || /[\u0000-\u001f\u007f]/.test(input.name)) throw Object.assign(new Error('catalog_name_required'), { status: 400 });
  const name = input.name.normalize('NFKC').trim().replace(/\s+/g, ' ');
  if (!name || name.length > 120) throw Object.assign(new Error('catalog_name_required'), { status: 400 });
  const norm = canonicalName(name);
  const existing = await sb(ctx, spec.table, '?select=' + spec.columns + '&order=name.asc&limit=1000');
  if (!Array.isArray(existing)) throw Object.assign(new Error('catalog_read_failed'), { status: 502 });
  const match = existing.find((row) => canonicalName(row.name) === norm);
  if (match) return { ok: true, kind, record: match, created: false };

  const row = { name };
  if (kind === 'brand') {
    let slug = catalogSlug(name);
    if (existing.some((record) => record.slug === slug && canonicalName(record.name) !== norm)) {
      slug = (slug.slice(0, 62) + '-' + crypto.createHash('sha256').update(norm).digest('hex').slice(0, 8));
    }
    row.slug = slug;
    row.is_active = true;
  } else if (kind === 'store') {
    let slug = catalogSlug(name);
    if (existing.some((record) => record.slug === slug && canonicalName(record.name) !== norm)) {
      slug = slug.slice(0, 62) + '-' + crypto.createHash('sha256').update(norm).digest('hex').slice(0, 8);
    }
    row.slug = slug;
    row.status = 'inactive';
  }
  const inserted = await sb(ctx, spec.table, '?on_conflict=' + spec.conflict, 'POST', [row], 'resolution=ignore-duplicates,return=representation');
  if (Array.isArray(inserted) && inserted[0]) {
    if (kind !== 'store') await remember(ctx, kind, inserted[0].id, sessionOf(input)); // a store has dependants that cascade: never cleaned up automatically
    return { ok: true, kind, record: inserted[0], created: true };
  }

  // A concurrent identical request may have won the unique-key race. Resolve only to the same name.
  const identity = spec.unique === 'name' ? name : row.slug;
  const winner = await sb(ctx, spec.table, '?select=' + spec.columns + '&' + spec.unique + '=eq.' + encodeURIComponent(identity) + '&limit=2');
  const sameName = Array.isArray(winner) && winner.find((record) => canonicalName(record.name) === norm);
  if (sameName) return { ok: true, kind, record: sameName, created: false };
  throw Object.assign(new Error('catalog_identity_conflict'), { status: 409 });
}

function normalizeSectionFilters(value) {
  if (value == null) return {};
  if (typeof value !== 'object' || Array.isArray(value)) throw Object.assign(new Error('invalid_section_filters'), { status: 400 });
  const allowed = new Set(['brand', 'store', 'cat', 'occ', 'note', 'flag', 'size_ml', 'min', 'max', 'sort', 'limit']);
  const out = {};
  for (const [key, raw] of Object.entries(value)) {
    if (!allowed.has(key)) throw Object.assign(new Error('invalid_section_filter'), { status: 400 });
    if (key === 'size_ml') {
      const number = Number(raw);
      if (!Number.isInteger(number) || number < 1 || number > 10000) throw Object.assign(new Error('invalid_section_filter'), { status: 400 });
      out[key] = number;
    } else if (key === 'min' || key === 'max') {
      if (raw === '' || raw == null) continue;
      const number = Number(raw);
      if (!Number.isFinite(number) || number < 0 || number > 10000000) throw Object.assign(new Error('invalid_section_filter'), { status: 400 });
      out[key] = number;
    } else if (key === 'limit') {
      const number = Number(raw);
      if (!Number.isInteger(number) || number < 1 || number > 24) throw Object.assign(new Error('invalid_section_filter'), { status: 400 });
      out[key] = number;
    } else if (key === 'sort') {
      if (!['relevance', 'price_asc', 'price_desc'].includes(raw)) throw Object.assign(new Error('invalid_section_filter'), { status: 400 });
      if (raw !== 'relevance') out[key] = raw;
    } else {
      const text = bounded(raw, '', 120);
      if (!text) throw Object.assign(new Error('invalid_section_filter'), { status: 400 });
      out[key] = text;
    }
  }
  return out;
}

function normalizeArchive(item) {
  if (!item || typeof item !== 'object' || Array.isArray(item)) throw Object.assign(new Error('invalid_archive_item'), { status: 400 });
  const id = UUID.test(String(item.id || '')) ? String(item.id) : null;
  const elementId = bounded(item.element_id || (!id && item.id) || '', '', 200);
  if (!elementId) throw Object.assign(new Error('archive_element_id_required'), { status: 400 });
  return {
    id,
    row: {
      element_id: elementId,
      kind: bounded(item.kind, 'element', 80) || 'element',
      name: item.name == null ? null : bounded(item.name, '', 300) || null,
      payload: objectPayload(item.payload, item)
    }
  };
}

function normalizeSaved(item) {
  if (!item || typeof item !== 'object' || Array.isArray(item)) throw Object.assign(new Error('invalid_saved_element'), { status: 400 });
  return {
    id: UUID.test(String(item.id || '')) ? String(item.id) : null,
    row: {
      name: bounded(item.name || item.id, 'عنصر', 300) || 'عنصر',
      kind: bounded(item.kind, 'element', 80) || 'element',
      category: item.category == null ? null : bounded(item.category, '', 100) || null,
      payload: objectPayload(item.payload, item)
    }
  };
}

async function mergeArchive(ctx, incoming, current) {
  for (const item of incoming) {
    const normalized = normalizeArchive(item);
    const { id, row } = normalized;
    let existing = id ? current.find((x) => x.id === id) : null;
    if (id && !existing) throw Object.assign(new Error('unknown_archive_id'), { status: 400 });
    if (!existing) existing = current.find((x) => x.element_id === row.element_id);
    const comparable = (x) => ({ element_id: x.element_id, kind: x.kind, name: x.name || null, payload: x.payload });
    if (existing) {
      if (!same(comparable(existing), row)) {
        await sb(ctx, 'editor_archive', '?id=eq.' + encodeURIComponent(existing.id), 'PATCH', row);
        Object.assign(existing, row);
      }
      continue;
    }
    const duplicate = current.find((x) => same(comparable(x), row));
    if (duplicate) continue;
    const inserted = await sb(ctx, 'editor_archive', '', 'POST', [row]);
    if (Array.isArray(inserted) && inserted[0]) current.push(inserted[0]);
  }
}

async function mergeSaved(ctx, incoming, current) {
  for (const item of incoming) {
    const normalized = normalizeSaved(item);
    const { id, row } = normalized;
    let existing = id ? current.find((x) => x.id === id) : null;
    if (id && !existing) throw Object.assign(new Error('unknown_saved_element_id'), { status: 400 });
    const comparable = (x) => ({ name: x.name, kind: x.kind, category: x.category || null, payload: x.payload });
    if (existing) {
      if (!same(comparable(existing), row)) {
        await sb(ctx, 'editor_saved_elements', '?id=eq.' + encodeURIComponent(existing.id), 'PATCH', row);
        Object.assign(existing, row);
      }
      continue;
    }
    if (current.some((x) => same(comparable(x), row))) continue;
    const inserted = await sb(ctx, 'editor_saved_elements', '', 'POST', [row]);
    if (Array.isArray(inserted) && inserted[0]) current.push(inserted[0]);
  }
}

async function saveLibrary(ctx, input) {
  const data = input && input.library;
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw Object.assign(new Error('invalid_library'), { status: 400 });
  const expected = String(input.expectedRevision || data.expectedRevision || '');
  if (!/^[a-f0-9]{64}$/i.test(expected)) throw Object.assign(new Error('library_revision_required'), { status: 428 });
  const current = await library(ctx);
  if (expected !== current.revision) throw Object.assign(new Error('library_revision_conflict'), { status: 409 });
  const archive = Array.isArray(data.archive) ? data.archive.slice(0, 1000) : [];
  const saved = Array.isArray(data.savedElements) ? data.savedElements.slice(0, 1000) : [];
  if (JSON.stringify({ archive, saved }).length > 800000) throw Object.assign(new Error('library_too_large'), { status: 400 });
  // Merge by identity; absence from a client snapshot never means delete from shared storage.
  await mergeArchive(ctx, archive, current.archive);
  await mergeSaved(ctx, saved, current.savedElements);
  return { ok: true, revision: (await library(ctx)).revision };
}

const LIBRARY_TABLES = { archive: 'editor_archive', saved: 'editor_saved_elements', media: 'media_library' };
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MEDIA_BUCKET = 'site-media';
/* Only files this editor uploaded (random name under uploads/) are ever removed from Storage. */
const UPLOAD_PATH = /^uploads\/\d{4}\/[0-9a-f]{20}\.(?:jpg|png|webp|gif|avif|mp4|webm)$/;
/* Every column of the site's own tables that can hold the address of an uploaded file (a product picture, a store logo, …). When a table
   gets a new picture column, add it here, or a file that column uses could be removed from Storage. */
const FILE_COLUMNS = [['aromatic_notes', ['image_url']], ['brands', ['official_logo_url']], ['categories', ['image_url']], ['occasions', ['image_url']],
  ['product_images', ['image_url']], ['profiles', ['avatar_url']], ['stores', ['image_url', 'logo_url']]];

function storagePathOf(row) {
  const fromUrl = String(row.file_url || '').split('/storage/v1/object/public/' + MEDIA_BUCKET + '/')[1] || '';
  const path = String(row.storage_path || fromUrl);
  return UPLOAD_PATH.test(path) ? path : '';
}

/* Where an uploaded file is still used. `unknown` means a check could not run, which must keep the file, never delete it. */
async function mediaFileUse(ctx, row, path, draftUses) {
  const used = []; let unknown = false;
  if (draftUses) used.push('تصميم مفتوح في المحرر ولم يُحفظ بعد');
  try {
    const text = await require('./editor.js').internals.currentDesignText();
    if (typeof text !== 'string') unknown = true; else if (text.includes(path)) used.push('تصميم الموقع');
  } catch (_) { unknown = true; }
  try {
    const twins = await sb(ctx, 'media_library', '?select=id&id=neq.' + encodeURIComponent(row.id) + '&or=(storage_path.eq.' + encodeURIComponent(path) + ',file_url.ilike.*' + encodeURIComponent(path) + ')&limit=1');
    if (Array.isArray(twins) && twins.length) used.push('نسخة أخرى في مكتبة الوسائط');
    const lib = await library(ctx);
    if (JSON.stringify([lib.archive, lib.savedElements]).includes(path)) used.push('عنصر محفوظ أو مؤرشف في المكتبة');
  } catch (_) { unknown = true; }
  for (const [table, columns] of FILE_COLUMNS) {
    try {
      const hit = await sb(ctx, table, '?select=id&limit=1&or=(' + columns.map((c) => c + '.ilike.*' + encodeURIComponent(path) + '*').join(',') + ')');
      if (Array.isArray(hit) && hit.length) used.push('جدول ' + table);
    } catch (_) { unknown = true; }
  }
  return { used, unknown };
}

async function removeStorageFile(ctx, path) {
  // a file the editor put in the media bucket (R2) is removed from there too; an older one lives in Supabase (a file in both is removed from both)
  if (!(await require('../lib/media-store.js').remove(path))) throw Object.assign(new Error('storage_delete_failed'), { status: 502 });
  const r = await fetch(ctx.supabaseUrl + '/storage/v1/object/' + MEDIA_BUCKET + '/' + path, {
    method: 'DELETE', headers: { apikey: ctx.serviceRoleKey, Authorization: 'Bearer ' + ctx.serviceRoleKey }
  });
  if (!r.ok && r.status !== 404) throw Object.assign(new Error('storage_delete_failed'), { status: 502 });
}

/* «حذف نهائي» in the library window: removes exactly one library row, by its id, after confirming it exists, and confirms it is gone.
   For a media row the uploaded file itself is also removed from Storage, so nothing is kept for ever, but ONLY when nothing still uses it:
   the site design, another library row, a saved or archived element, or a picture column of the catalogue. If it is used, or a check could
   not run, the row goes and the file stays (pages keep working) and the answer says why. */
async function deleteLibraryItem(ctx, input) {
  const kind = String(input && input.kind || '');
  const table = Object.hasOwn(LIBRARY_TABLES, kind) ? LIBRARY_TABLES[kind] : '';
  const id = String(input && input.id || '');
  if (!table) throw Object.assign(new Error('invalid_library_kind'), { status: 400 });
  if (!UUID_RE.test(id)) throw Object.assign(new Error('invalid_library_id'), { status: 400 });
  const query = '?id=eq.' + encodeURIComponent(id);
  const found = await sb(ctx, table, query + (kind === 'media' ? '&select=id,file_url,storage_path' : '&select=id'));
  if (!Array.isArray(found) || !found.length) throw Object.assign(new Error('library_item_not_found'), { status: 404 });
  let file = 'none', keptBecause = [];
  if (kind === 'media') {
    const path = storagePathOf(found[0]);
    if (!path) { file = 'kept'; keptBecause = ['ملف لم يرفعه المحرر']; }
    else {
      const use = await mediaFileUse(ctx, found[0], path, input.draftUses === true);
      if (use.used.length || use.unknown) { file = 'kept'; keptBecause = use.used.length ? use.used : ['تعذر التأكد أنه غير مستخدم']; }
      else { await removeStorageFile(ctx, path); file = 'removed'; }
    }
  }
  await sb(ctx, table, query, 'DELETE');
  const left = await sb(ctx, table, query + '&select=id');
  if (!Array.isArray(left) || left.length) throw Object.assign(new Error('library_delete_unconfirmed'), { status: 502 });
  return { ok: true, kind, id, file, keptBecause, revision: (await library(ctx)).revision };
}

function normalizeSectionTimer(value) {
  if (value == null) return { timer_mode: 'none', starts_at: null, ends_at: null, duration_hours: null };
  if (typeof value !== 'object' || Array.isArray(value)) throw Object.assign(new Error('invalid_section_timer'), { status: 400 });
  const mode = value.mode == null ? 'none' : value.mode;
  if (mode === 'none') return { timer_mode: 'none', starts_at: null, ends_at: null, duration_hours: null };
  if (mode === 'window') {
    const start = typeof value.starts_at === 'string' ? new Date(value.starts_at) : null;
    const end = typeof value.ends_at === 'string' ? new Date(value.ends_at) : null;
    if (!start || !end || !Number.isFinite(start.getTime()) || !Number.isFinite(end.getTime()) || end <= start) throw Object.assign(new Error('invalid_section_timer'), { status: 400 });
    return { timer_mode: 'window', starts_at: start.toISOString(), ends_at: end.toISOString(), duration_hours: null };
  }
  if (mode === 'duration') {
    const hours = Number(value.duration_hours);
    if (!Number.isSafeInteger(hours) || hours < 1 || hours > 2147483647) throw Object.assign(new Error('invalid_section_timer'), { status: 400 });
    const end = new Date(Date.now() + hours * 60 * 60 * 1000);
    if (!Number.isFinite(end.getTime())) throw Object.assign(new Error('invalid_section_timer'), { status: 400 });
    return { timer_mode: 'duration', starts_at: null, ends_at: end.toISOString(), duration_hours: hours };
  }
  throw Object.assign(new Error('invalid_section_timer'), { status: 400 });
}

const SECTION_REF = /^x-[a-z0-9_-]{1,36}$/i;

/* What a section body says, checked and normalised: the same rules whether the section is being made or its content is being changed. */
async function parseSection(ctx, section) {
  const name = String(section && section.name || '').trim().slice(0, 200);
  if (!name) throw Object.assign(new Error('section_name_required'), { status: 400 });
  const mode = section.selection_mode == null ? 'auto' : section.selection_mode;
  if (!['auto', 'manual'].includes(mode)) throw Object.assign(new Error('invalid_section_selection_mode'), { status: 400 });
  const timer = normalizeSectionTimer(section.timer);
  // The purpose is the short label the owner types ("الغرض من السيكشن"); the brand/store/perfume/occasion/note tools send their own kind.
  const purpose = bounded(section.purpose, '', 80);
  if (!purpose || /[\u0000-\u001f\u007f]/.test(purpose)) throw Object.assign(new Error('invalid_section_purpose'), { status: 400 });
  const filters = normalizeSectionFilters(section.filters);
  const productSizeIds = Array.isArray(section.product_size_ids) ? Array.from(new Set(section.product_size_ids)) : [];
  if (productSizeIds.length > 2000 || productSizeIds.some((id) => typeof id !== 'string' || !UUID.test(id))) throw Object.assign(new Error('invalid_section_items'), { status: 400 });
  if (mode === 'manual' && !productSizeIds.length) throw Object.assign(new Error('manual_section_items_required'), { status: 400 });
  if (mode === 'auto' && productSizeIds.length) throw Object.assign(new Error('auto_section_cannot_have_manual_items'), { status: 400 });
  if (mode === 'manual') {
    const available = new Set((await perfumes(ctx, {})).map((row) => row.product_size_id));
    if (productSizeIds.some((id) => !available.has(id))) throw Object.assign(new Error('section_item_not_available'), { status: 400 });
  }
  return { name, mode, timer, purpose, filters, productSizeIds };
}

async function createSection(ctx, input) {
  const section = input && input.section;
  const requestedId = section && section.element_id;
  if (requestedId != null && (typeof requestedId !== 'string' || !SECTION_REF.test(requestedId))) throw Object.assign(new Error('invalid_section_element_id'), { status: 400 });
  const { name, mode, timer, purpose, filters, productSizeIds } = await parseSection(ctx, section || {});
  const elementId = requestedId || ('x-' + crypto.randomUUID().replace(/-/g, ''));
  const rows = await sb(ctx, 'editor_sections', '', 'POST', [{
    element_id: elementId,
    name,
    purpose,
    selection_mode: mode,
    filters,
    ...timer,
    status: 'active'
  }]);
  const created = Array.isArray(rows) ? rows[0] : null;
  if (!created || !created.id) throw Object.assign(new Error('section_create_unconfirmed'), { status: 502 });
  await remember(ctx, 'section', created.id, sessionOf(input));
  if (productSizeIds.length) {
    try {
      const items = await sb(ctx, 'editor_section_items', '', 'POST', productSizeIds.map((productSizeId, sortOrder) => ({ section_id: created.id, product_size_id: productSizeId, sort_order: sortOrder })));
      if (!Array.isArray(items) || items.length !== productSizeIds.length) throw Object.assign(new Error('section_items_unconfirmed'), { status: 502 });
    } catch (error) {
      try { await sb(ctx, 'editor_sections', '?id=eq.' + encodeURIComponent(created.id), 'DELETE'); } catch (_) { /* rollback is best effort and scoped to the row just created */ }
      throw error;
    }
  }
  return { ok: true, ref: elementId, section: created, itemCount: productSizeIds.length };
}

function refOf(input) {
  const ref = input && input.ref;
  if (typeof ref !== 'string' || !SECTION_REF.test(ref)) throw Object.assign(new Error('invalid_section_element_id'), { status: 400 });
  return ref;
}
async function sectionRow(ctx, ref) {
  const rows = await sb(ctx, 'editor_sections', '?element_id=eq.' + encodeURIComponent(ref) + '&status=eq.active&select=id,element_id,name,purpose,selection_mode,filters,timer_mode,starts_at,ends_at,duration_hours&limit=1');
  const row = Array.isArray(rows) ? rows[0] : null;
  if (!row || !row.id) throw Object.assign(new Error('section_not_found'), { status: 404 });
  return row;
}

/* «تعديل المحتوى»: what a section card holds now, in the shape the creation panel fills itself from (the perfumes with their names; one the catalogue no longer offers comes back with no name). */
async function getSection(ctx, input) {
  const ref = refOf(input), row = await sectionRow(ctx, ref);
  const items = await sb(ctx, 'editor_section_items', '?section_id=eq.' + encodeURIComponent(row.id) + '&select=product_size_id,sort_order&order=sort_order.asc');
  const ids = (Array.isArray(items) ? items : []).map((x) => x.product_size_id);
  const known = new Map();
  if (ids.length) (await perfumes(ctx, {})).forEach((p) => known.set(p.product_size_id, p));
  const timer = row.timer_mode === 'window' ? { mode: 'window', starts_at: row.starts_at, ends_at: row.ends_at }
    : row.timer_mode === 'duration' ? { mode: 'duration', duration_hours: row.duration_hours, ends_at: row.ends_at } : { mode: 'none' };
  return {
    ok: true,
    section: {
      ref, name: row.name, purpose: row.purpose, selection_mode: row.selection_mode, filters: row.filters && typeof row.filters === 'object' ? row.filters : {}, timer,
      items: ids.map((id) => { const p = known.get(id); return { product_size_id: id, product_id: p ? p.product_id : null, name: p ? p.name : null, size_label: p ? (p.size_label || null) : null }; })
    }
  };
}

/* Changes what a section card holds, in place: the same record, so every card that shows it follows. The perfumes are replaced as a set; a failure while putting the new ones in puts the old ones back. */
async function updateSection(ctx, input) {
  const ref = refOf(input), row = await sectionRow(ctx, ref);
  const { name, mode, timer, purpose, filters, productSizeIds } = await parseSection(ctx, input.section || {});
  /* a timer of «a duration from the first save» that was not changed keeps the moment it already counts to: editing the name must not restart it */
  const keepClock = timer.timer_mode === 'duration' && row.timer_mode === 'duration' && Number(row.duration_hours) === timer.duration_hours && row.ends_at;
  const patch = { name, purpose, selection_mode: mode, filters, ...timer, ...(keepClock ? { ends_at: row.ends_at } : {}) };
  const oldItems = await sb(ctx, 'editor_section_items', '?section_id=eq.' + encodeURIComponent(row.id) + '&select=product_size_id,sort_order&order=sort_order.asc');
  const rows = await sb(ctx, 'editor_sections', '?id=eq.' + encodeURIComponent(row.id), 'PATCH', patch);
  if (!Array.isArray(rows) || !rows[0]) throw Object.assign(new Error('section_update_unconfirmed'), { status: 502 });
  const put = (list) => list.length ? sb(ctx, 'editor_section_items', '', 'POST', list.map((id, sortOrder) => ({ section_id: row.id, product_size_id: id, sort_order: sortOrder }))) : Promise.resolve([]);
  const was = (Array.isArray(oldItems) ? oldItems : []).map((x) => x.product_size_id);
  if (JSON.stringify(was) !== JSON.stringify(productSizeIds)) {
    await sb(ctx, 'editor_section_items', '?section_id=eq.' + encodeURIComponent(row.id), 'DELETE');
    try {
      const made = await put(productSizeIds);
      if (!Array.isArray(made) || made.length !== productSizeIds.length) throw Object.assign(new Error('section_items_unconfirmed'), { status: 502 });
    } catch (error) {
      try { await sb(ctx, 'editor_section_items', '?section_id=eq.' + encodeURIComponent(row.id), 'DELETE'); await put(was); } catch (_) { /* best effort: the old perfumes go back */ }
      throw error;
    }
  }
  return { ok: true, ref, section: rows[0], itemCount: productSizeIds.length };
}

module.exports = async function editorData(req, res) {
  if (req.method !== 'GET' && req.method !== 'POST') return reply(res, 405, { ok: false, error: 'method_not_allowed' });
  try {
    const ctx = requireRoles(await getContext(req), ['platform_admin']);
    if (ctx.error) return reply(res, ctx.status, { ok: false, error: ctx.error });
    const input = req.method === 'POST' ? bodyOf(req) : (req.query || {});
    const action = input.action || 'library';
    if (action === 'options') return reply(res, 200, { ok: true, options: await options(ctx) });
    if (action === 'perfumes') return reply(res, 200, { ok: true, rows: await perfumes(ctx, input.filters || {}) });
    if (action === 'library' && req.method === 'GET') return reply(res, 200, { ok: true, library: await library(ctx) });
    if (action === 'library.save' && req.method === 'POST') return reply(res, 200, await saveLibrary(ctx, input));
    if (action === 'library.delete' && req.method === 'POST') return reply(res, 200, await deleteLibraryItem(ctx, input));
    if (action === 'catalog.create' && req.method === 'POST') return reply(res, 200, await createCatalogRecord(ctx, input));
    if (action === 'section.create' && req.method === 'POST') return reply(res, 200, await createSection(ctx, input));
    if (action === 'section.get') return reply(res, 200, await getSection(ctx, input));
    if (action === 'section.update' && req.method === 'POST') return reply(res, 200, await updateSection(ctx, input));
    if (action === 'cleanup.run' && req.method === 'POST') return reply(res, 200, await cleanupSweep(ctx));
    if (action === 'cleanup.keep' && req.method === 'POST') return reply(res, 200, await cleanupKeep(ctx, input));
    if (action === 'cleanup.discard' && req.method === 'POST') return reply(res, 200, await cleanupDiscard(ctx, input));
    return reply(res, 400, { ok: false, error: 'unknown_action' });
  } catch (e) {
    reply(res, e.status || 502, { ok: false, error: e.message === 'supabase_request_failed' ? 'data_provider_failed' : (e.message || 'editor_data_failed') });
  }
};
