// A client can have several active cards whose artwork is the same picture cropped differently. The tracker cannot tell those
// apart (it reports whichever it matched), so scanning one could show another's layout. Cards of the same client whose images
// look alike are therefore tracked as ONE target -- the one the client has set up (own layout, then an ad video, then the
// lowest card number). Cards with genuinely different artwork are untouched and stay separate targets.
export const LOOKALIKE_MAX_DISTANCE = 18; // of 64 bits; unrelated pictures sit around 32
const _hashCache = new Map();
export function imageHash(url) {
  const key = String(url || '').split('?')[0];
  if (!_hashCache.has(key)) {
    _hashCache.set(key, new Promise((resolve) => {
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.onload = () => {
        try {
          const c = document.createElement('canvas');
          c.width = 9; c.height = 8;
          const ctx = c.getContext('2d', { willReadFrequently: true });
          ctx.drawImage(img, 0, 0, 9, 8);
          const d = ctx.getImageData(0, 0, 9, 8).data;
          const bits = [];
          for (let y = 0; y < 8; y += 1) for (let x = 0; x < 8; x += 1) {
            const a = (y * 9 + x) * 4; const b = (y * 9 + x + 1) * 4;
            bits.push(d[a] * 0.3 + d[a + 1] * 0.59 + d[a + 2] * 0.11 > d[b] * 0.3 + d[b + 1] * 0.59 + d[b + 2] * 0.11 ? 1 : 0);
          }
          resolve(bits);
        } catch { resolve(null); }
      };
      img.onerror = () => resolve(null);
      img.src = url;
    }));
  }
  return _hashCache.get(key);
}
export function hashDistance(a, b) { let n = 0; for (let i = 0; i < a.length; i += 1) if (a[i] !== b[i]) n += 1; return n; }
export async function dropLookAlikeCards(targets) {
  const byClient = new Map();
  targets.forEach((t, i) => { if (t?.clientId) { if (!byClient.has(t.clientId)) byClient.set(t.clientId, []); byClient.get(t.clientId).push(i); } });
  const drop = new Set();
  for (const idxs of byClient.values()) {
    if (idxs.length < 2) continue;
    const hashes = await Promise.all(idxs.map((i) => imageHash(targets[i].imageUrl)));
    const rank = (i) => [targets[i].layoutCustomized ? 0 : 1, targets[i].adVideoUrl ? 0 : 1, targets[i].cardNumber ?? 999];
    const order = idxs.map((i, k) => ({ i, h: hashes[k] })).sort((x, y) => { const a = rank(x.i); const b = rank(y.i); return a[0] - b[0] || a[1] - b[1] || a[2] - b[2]; });
    const kept = [];
    for (const cand of order) {
      if (cand.h && kept.some((k) => k.h && hashDistance(k.h, cand.h) <= LOOKALIKE_MAX_DISTANCE)) drop.add(cand.i);
      else kept.push(cand);
    }
  }
  return drop.size ? targets.filter((_, i) => !drop.has(i)) : targets;
}

// A link for ONE card (?card=N) that was printed/written for a look-alike of the client's best card: the printed QR or NFC tag can carry the
// wrong number (e.g. Card 1's), while the picture in front of the camera is the same artwork as the client's customised card. Such a link is
// treated as that best-ranked look-alike, the same card the open camera would pick. Genuinely different pictures are left alone.
export async function resolveLookAlikeCardNumber(clientId, cardNumber, cards) {
  try {
    const all = (cards || []).filter((c) => c.clientId === clientId);
    const mine = all.find((c) => String(c.cardNumber) === String(cardNumber));
    if (!mine || all.length < 2) return cardNumber;
    const hashes = await Promise.all(all.map((c) => imageHash(c.imageUrl)));
    const mineHash = hashes[all.indexOf(mine)];
    if (!mineHash) return cardNumber;
    const rank = (c) => [c.layoutCustomized ? 0 : 1, c.adVideoUrl ? 0 : 1, c.cardNumber ?? 999];
    const better = (a, b) => { const x = rank(a); const y = rank(b); return x[0] - y[0] || x[1] - y[1] || x[2] - y[2]; };
    let best = mine;
    all.forEach((c, i) => { if (c !== mine && hashes[i] && hashDistance(mineHash, hashes[i]) <= LOOKALIKE_MAX_DISTANCE && better(c, best) < 0) best = c; });
    return best.cardNumber;
  } catch { return cardNumber; }
}


// Card numbers of ONE client that the open camera would NOT track because a better-ranked card of theirs has the same picture. The AR view uses
// this so that it follows exactly the same rule as the Magic Camera. `cards` is the public magic-cards list.
export async function lookAlikeDroppedNumbers(clientId, cards) {
  try {
    const mine = (cards || []).filter((c) => c.clientId === clientId);
    if (mine.length < 2) return new Set();
    const kept = await dropLookAlikeCards(mine.map((c) => ({ ...c })));
    const keptNums = new Set(kept.map((c) => String(c.cardNumber)));
    return new Set(mine.map((c) => String(c.cardNumber)).filter((n) => !keptNums.has(n)));
  } catch { return new Set(); }
}
