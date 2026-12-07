// READ-ONLY report: for the queries the app runs most, says whether MongoDB uses an index or reads the whole collection.
// It only counts and explains; it never writes, creates or drops anything.
//
//   cd /var/www/huntscard-platform/backend && node scripts/index-report.js
//
// Uses MONGODB_URI from .env, like the server. Each line: collection size, the query, the verdict, the index used.
require('dotenv').config();
const mongoose = require('mongoose');
const { summarizePlan, verdict } = require('../utils/queryPlan');
const { stringEq } = require('../utils/indexedQuery');

const Client = require('../models/Client');
const Card = require('../models/Card');
const CardRequest = require('../models/CardRequest');
const MagicPosterOrder = require('../models/MagicPosterOrder');
const Notification = require('../models/Notification');
const Contact = require('../models/Contact');
const SupportTicket = require('../models/SupportTicket');
const ContactMessage = require('../models/ContactMessage');

const SAMPLE_ID = 'zz-sample-not-real';
const QUERIES = [
  ['Client: login by phone', Client, { phone: '9999999999' }],
  ['Client: login by email', Client, Client.byLoginEmail('x@example.com')],
  ['Client: login (email or phone)', Client, { $or: [Client.byLoginEmail('x@example.com'), { phone: '9999999999' }] }],
  ['Client: by clientId', Client, { clientId: SAMPLE_ID }],
  ['Client: admin list, oldest first', Client, {}, { createdAt: 1 }],
  ['Client: paid and not chip-encoded', Client, { paid: true, chipEncoded: false }],
  ['Card: client + card number', Card, { clientId: SAMPLE_ID, cardNumber: 1 }],
  ['CardRequest: by Razorpay payment id', CardRequest, { razorpayPaymentId: stringEq('pay_sample') }],
  ['CardRequest: pending, newest first', CardRequest, { status: 'pending' }, { createdAt: -1 }],
  ['CardRequest: client history', CardRequest, { clientId: SAMPLE_ID }, { createdAt: -1 }],
  ['MagicPosterOrder: by Razorpay payment id', MagicPosterOrder, { razorpayPaymentId: stringEq('pay_sample') }],
  ['MagicPosterOrder: paid and ordered count', MagicPosterOrder, { paymentStatus: 'paid', status: 'ordered' }],
  ['Notification: unread for a client', Notification, { clientId: SAMPLE_ID, read: false }, { createdAt: -1 }],
  ['Contact: by client', Contact, { clientId: SAMPLE_ID }],
  ['SupportTicket: by client', SupportTicket, { clientId: SAMPLE_ID }],
  ['ContactMessage: newest first', ContactMessage, {}, { createdAt: -1 }],
];

async function main() {
  if (!process.env.MONGODB_URI) throw new Error('MONGODB_URI is not set');
  await mongoose.connect(process.env.MONGODB_URI, { serverSelectionTimeoutMS: 10000 });
  let slow = 0;
  for (const [label, Model, filter, sort] of QUERIES) {
    const size = await Model.estimatedDocumentCount();
    let q = Model.find(filter);
    if (sort) q = q.sort(sort);
    const s = summarizePlan(await q.explain('queryPlanner'));
    const v = verdict(s);
    if (v !== 'ok') slow += 1;
    console.log(`${v.padEnd(44)} ${label}  [${Model.collection.name}: ${size} docs] index: ${s.index || 'none'}`);
  }
  console.log(`\n${slow} of ${QUERIES.length} queries need attention.`);
  await mongoose.disconnect();
}

main().catch((err) => { console.error('index-report failed:', err.message); process.exit(1); });
