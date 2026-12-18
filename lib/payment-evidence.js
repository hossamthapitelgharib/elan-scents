/* The bank slip (or screenshot) an admin uploads to prove a store paid its commission claims (stage 4 of the purchase flow).
   The file lives in the private `commission-payment-evidence` bucket under payments/<store id>/<uuid>.<ext>; the database row that names it
   (commission_payment_evidence) is written by the platform_attach_payment_evidence function, never by a client. Nothing here decides whether a payment is
   accepted: that is the database's acceptance function, which also refuses a slip that was already used for another payment. */
const crypto = require('node:crypto');

const EVIDENCE_BUCKET = 'commission-payment-evidence';
const EVIDENCE_URL_TTL_SECONDS = 600;
const MAX_EVIDENCE_BYTES = 10 * 1024 * 1024;
const EVIDENCE_TYPES = {
  'application/pdf': { extension: 'pdf', magic: bytes => bytes.subarray(0, 5).toString('ascii') === '%PDF-' },
  'image/jpeg': { extension: 'jpg', magic: bytes => bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff },
  'image/png': { extension: 'png', magic: bytes => bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) }
};

function safeFilename(name) { return String(name || 'evidence').replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 255) || 'evidence'; }

/* The file as the page sends it: { name, type, data: base64 }. The declared type must be one of the three and the first bytes must agree with it. */
function decodeEvidence(file) {
  if (!file || typeof file !== 'object') return { error: 'evidence_file_required' };
  const type = String(file.type || '').toLowerCase();
  const spec = EVIDENCE_TYPES[type];
  if (!spec) return { error: 'unsupported_evidence_type' };
  const encoded = String(file.data || '');
  // Too long to be a slip is said as such (413) before the text is even looked at, so a huge file never costs a regular-expression pass.
  if (encoded.length > Math.ceil(MAX_EVIDENCE_BYTES / 3) * 4 + 8) return { error: 'evidence_file_too_large' };
  if (!encoded || !/^[A-Za-z0-9+/]*={0,2}$/.test(encoded) || encoded.length % 4 !== 0) return { error: 'invalid_evidence_file' };
  const bytes = Buffer.from(encoded, 'base64');
  if (!bytes.length) return { error: 'evidence_file_required' };
  if (bytes.length > MAX_EVIDENCE_BYTES) return { error: 'evidence_file_too_large' };
  if (!spec.magic(bytes)) return { error: 'invalid_evidence_file' };
  return { type, spec, bytes, filename: safeFilename(file.name) };
}

async function storageRequest(context, path, options = {}) {
  return fetch(`${context.supabaseUrl}/storage/v1${path}`, {
    ...options,
    headers: { apikey: context.serviceRoleKey, Authorization: `Bearer ${context.serviceRoleKey}`, ...(options.headers || {}) }
  });
}

async function removeEvidence(context, storagePath) {
  await storageRequest(context, `/object/${EVIDENCE_BUCKET}/${storagePath}`, { method: 'DELETE' }).catch(() => {});
}

/* Stores the file, then asks the database to record it for this store. Returns { record } or { error }. A file whose record failed is removed again. */
async function storeEvidence(context, storeId, actor, file) {
  const decoded = decodeEvidence(file);
  if (decoded.error) return { error: decoded.error };
  const storagePath = `payments/${storeId}/${crypto.randomUUID()}.${decoded.spec.extension}`;
  const upload = await storageRequest(context, `/object/${EVIDENCE_BUCKET}/${storagePath}`, {
    method: 'POST', headers: { 'Content-Type': decoded.type, 'Cache-Control': 'no-store', 'x-upsert': 'false' }, body: decoded.bytes
  });
  if (!upload.ok) return { error: 'evidence_upload_failed' };
  const sha256 = crypto.createHash('sha256').update(decoded.bytes).digest('hex');
  let id = null;
  try {
    const response = await fetch(`${context.supabaseUrl}/rest/v1/rpc/platform_attach_payment_evidence`, {
      method: 'POST',
      headers: { apikey: context.serviceRoleKey, Authorization: `Bearer ${context.serviceRoleKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ p_store_id: storeId, p_storage_path: storagePath, p_filename: decoded.filename, p_mime: decoded.type, p_size: decoded.bytes.length, p_sha256: sha256, p_actor: actor })
    });
    const result = await response.json().catch(() => null);
    if (response.ok && typeof result === 'string') id = result;
  } catch (_) { id = null; }
  if (!id) { await removeEvidence(context, storagePath); return { error: 'evidence_record_failed' }; }
  return { record: { id, storagePath, name: decoded.filename, type: decoded.type, size: decoded.bytes.length, sha256 } };
}

/* A link that works for ten minutes, for an admin who wants to look at a slip again. */
async function signEvidence(context, storagePath) {
  const response = await storageRequest(context, `/object/sign/${EVIDENCE_BUCKET}/${encodeURIComponent(storagePath)}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ expiresIn: EVIDENCE_URL_TTL_SECONDS })
  });
  let data = null; try { data = await response.json(); } catch (_) { data = null; }
  if (!response.ok || !data || typeof data.signedURL !== 'string') return null;
  return `${context.supabaseUrl}/storage/v1${data.signedURL}`;
}

module.exports = { EVIDENCE_BUCKET, EVIDENCE_URL_TTL_SECONDS, MAX_EVIDENCE_BYTES, EVIDENCE_TYPES, safeFilename, decodeEvidence, storageRequest, storeEvidence, removeEvidence, signEvidence };
