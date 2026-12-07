// Compares collection counts of the live database with a restored copy.
// live / restored: { collectionName: count }
// A restored copy is allowed to be a little behind (the backup is older than "now"), but it must not be empty or
// missing a collection, and it must not have MORE documents than live by a large margin.
function compareCounts(live, restored, { maxBehindPct = 20 } = {}) {
  const rows = [];
  let ok = true;
  const names = Array.from(new Set([...Object.keys(live), ...Object.keys(restored)])).sort();
  for (const name of names) {
    const l = live[name];
    const r = restored[name];
    let status = "ok";
    if (r === undefined) status = "MISSING in restore";
    else if (l === undefined) status = "new in restore (not in live)";
    else if (l > 0 && r === 0) status = "EMPTY in restore";
    else if (l > 0 && ((l - r) / l) * 100 > maxBehindPct) status = `restore is ${Math.round(((l - r) / l) * 100)}% behind`;
    else if (r > l && l > 0 && ((r - l) / l) * 100 > maxBehindPct) status = "restore has MORE than live";
    if (status !== "ok" && status !== "new in restore (not in live)") ok = false;
    rows.push({ name, live: l, restored: r, status });
  }
  return { ok, rows };
}

module.exports = { compareCounts };
