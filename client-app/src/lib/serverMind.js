// Fetches the server-built tracking file for the Magic Camera gallery
// (backend/routes/publicMind.js) so the phone doesn't have to compile every
// target itself. Entirely optional: returns null for ANY reason it can't
// be used -- not built yet, the target list changed in between, network
// trouble, a corrupt file -- and the caller then compiles in the browser
// exactly as it always did.
import { API_URL } from '../api.js';
import { Compiler } from 'mind-ar/src/image-target/compiler.js';

export function normalizeTargetUrl(u) {
  try { return new URL(u, 'http://x').pathname; } catch { return String(u).split('?')[0]; }
}

async function fetchWithTimeout(url, ms) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), ms);
  try {
    return await fetch(url, { signal: ctrl.signal, cache: 'no-store' });
  } finally {
    clearTimeout(t);
  }
}

export async function fetchServerMind(targets, maxDim) {
  try {
    if (!targets || targets.length < 2) return null;
    const res = await fetchWithTimeout(`${API_URL}/api/public/magic-mind`, 6000);
    if (!res.ok) return null;
    const info = await res.json();
    if (!info || !info.ready || !info.file) return null;

    // Only usable if it was built for EXACTLY this target list, in this
    // order, at this resolution -- tracking indexes map 1:1 to targets.
    const mine = targets.map((t) => normalizeTargetUrl(t.imageUrl));
    const theirs = info.urls || [];
    if (info.dim !== maxDim || mine.length !== theirs.length || mine.some((u, i) => u !== normalizeTargetUrl(theirs[i]))) return null;

    const fileRes = await fetchWithTimeout(new URL(info.file, API_URL).href, 30000);
    if (!fileRes.ok) return null;
    const buffer = new Uint8Array(await fileRes.arrayBuffer());

    // Same decoder the tracker uses -- rejects a truncated/wrong-version file.
    const data = new Compiler().importData(buffer);
    if (!Array.isArray(data) || data.length !== targets.length) return null;
    return buffer;
  } catch {
    return null;
  }
}
