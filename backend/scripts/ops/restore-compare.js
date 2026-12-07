// Used by restore-test.sh. Read-only on the live database; reads counts from the restored copy in the temporary mongod.
// Env: MONGO_URI (live connection), LIVE_DB (database name), TEST_URI (temporary mongod, e.g. mongodb://127.0.0.1:27999).
// Prints a table, exits 1 when the restore looks wrong.
require("dotenv").config({ path: process.env.ENV_FILE || undefined });
const mongoose = require("mongoose");
const { compareCounts } = require("./compareCounts");

async function counts(uri, dbName) {
  const conn = await mongoose.createConnection(uri, { dbName, serverSelectionTimeoutMS: 15000 }).asPromise();
  try {
    const out = {};
    const cols = await conn.db.listCollections({}, { nameOnly: true }).toArray();
    for (const c of cols) {
      if (c.name.startsWith("system.")) continue;
      out[c.name] = await conn.db.collection(c.name).estimatedDocumentCount(); // metadata only, cheap
    }
    return out;
  } finally {
    await conn.close();
  }
}

(async () => {
  const { MONGO_URI, LIVE_DB, TEST_URI } = process.env;
  if (!MONGO_URI || !LIVE_DB || !TEST_URI) throw new Error("MONGO_URI, LIVE_DB and TEST_URI are required");
  if (TEST_URI === MONGO_URI) throw new Error("TEST_URI must not be the live connection");
  const live = await counts(MONGO_URI, LIVE_DB);
  const restored = await counts(TEST_URI, LIVE_DB);
  const { ok, rows } = compareCounts(live, restored);
  console.log("collection".padEnd(38), "live".padStart(10), "restored".padStart(10), " status");
  for (const r of rows) {
    console.log(r.name.padEnd(38), String(r.live ?? "-").padStart(10), String(r.restored ?? "-").padStart(10), " " + r.status);
  }
  console.log(ok ? "\nRESULT: restore looks good" : "\nRESULT: PROBLEM - check the rows above");
  process.exit(ok ? 0 : 1);
})().catch((e) => {
  console.error("restore-compare failed:", e.message);
  process.exit(2);
});
