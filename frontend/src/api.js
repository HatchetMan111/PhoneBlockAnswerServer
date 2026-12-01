// Thin wrappers around the phoneblock engine API (proxied under /pb).

async function jsonOrThrow(path, opts) {
  const r = await fetch(path, opts);
  const text = await r.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = { raw: text };
  }
  if (!r.ok) {
    const detail = data && (data.detail || data.error || data.raw);
    throw new Error(`${path}: HTTP ${r.status}${detail ? ' - ' + detail : ''}`);
  }
  return data;
}

export const getStatus = () => jsonOrThrow('/pb/api/status');
export const getCalls = () => jsonOrThrow('/pb/api/calls?limit=50');

// The engine expects application/x-www-form-urlencoded for /api/config.
export function postConfig(fields) {
  const body = new URLSearchParams(fields).toString();
  return jsonOrThrow('/pb/api/config', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body,
  });
}

export const runSync = () => jsonOrThrow('/pb/api/sync/run', { method: 'POST' });

// The installed dialog clip set as an ArrayBuffer (PBDS), or null if none.
export async function getDialog() {
  const r = await fetch('/pb/api/dialog');
  if (r.status === 404) return null;
  if (!r.ok) throw new Error(`/pb/api/dialog: HTTP ${r.status}`);
  return r.arrayBuffer();
}

export async function deleteRecording(seq) {
  const r = await fetch(`/pb/api/recording/delete?seq=${encodeURIComponent(seq)}`, {
    method: 'POST',
  });
  if (!r.ok) throw new Error(`delete recording ${seq}: HTTP ${r.status}`);
  return true;
}