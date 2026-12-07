// READ-ONLY report: which saved profile links are not safe http(s) links (for example a javascript: link)?
// Prints the client id and the field name only, never the value. It writes nothing.
//
//   cd /var/www/huntscard-platform/backend && node scripts/link-report.js
require('dotenv').config();
const mongoose = require('mongoose');
const Client = require('../models/Client');
const AttributeDefinition = require('../models/AttributeDefinition');
const { checkLink } = require('../utils/safeUrl');

const LINK_FIELDS = ['googleMapsUrl', 'instagramUrl', 'twitterUrl', 'portfolioUrl', 'huntsworldUrl'];

async function main() {
  if (!process.env.MONGODB_URI) throw new Error('MONGODB_URI is not set');
  await mongoose.connect(process.env.MONGODB_URI, { serverSelectionTimeoutMS: 10000 });
  const urlKeys = (await AttributeDefinition.find({ type: 'url' }).select('key').lean()).map((a) => a.key);
  let checked = 0;
  let bad = 0;
  for await (const c of Client.find({}).select(`clientId customAttributes ${LINK_FIELDS.join(' ')}`).lean()) {
    checked += 1;
    const values = LINK_FIELDS.map((f) => [f, c[f]]);
    for (const k of urlKeys) values.push([`customAttributes.${k}`, c.customAttributes && (c.customAttributes[k] ?? (c.customAttributes.get && c.customAttributes.get(k)))]);
    for (const [field, value] of values) {
      if (value === undefined || value === null || value === '') continue;
      const r = checkLink(value);
      if (!r.ok) { bad += 1; console.log(`NOT SAFE  client ${c.clientId}  ${field}  (${r.reason})`); }
    }
  }
  console.log(`\n${checked} clients checked, ${bad} unsafe link(s) found.`);
  await mongoose.disconnect();
}

main().catch((err) => { console.error('link-report failed:', err.message); process.exit(1); });
