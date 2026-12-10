const ExcelJS = require('exceljs');

// "Send me a copy of my data" (DPDP): one Excel file with everything we hold about a person, one sheet per kind,
// in plain column headings. Excel is the format because anyone can open it without special software, it reads like
// a table, and it can be loaded into another system. Built from the database, never from what is on screen.
// Left out on purpose: the password hash, one-time codes and tokens, payment signatures, and staff-only notes
// and assignments (they are ours, not the person's data).

const DENY = /^(_id|__v|passwordHash|.*hash|.*token.*|.*otp.*|.*secret.*|.*signature.*|takenBy|claimedBy|assignedTo|attendedBy|adminUnread|clientUnread|markAsRead|blocked|mustChangePassword|consentRecordedBy|internal.*|admin.*)$/i;

const humanize = (key) => key.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase());

function cell(value) {
  if (value === null || value === undefined) return '';
  if (value instanceof Date) return value;
  if (typeof value === 'object') {
    if (typeof value.toHexString === 'function') return String(value); // an id
    if (typeof value.toString === 'function' && value._bsontype === 'Decimal128') return value.toString();
    try { return JSON.stringify(value); } catch { return ''; }
  }
  return value;
}

function rowOf(doc) {
  const out = {};
  for (const [k, v] of Object.entries(doc || {})) {
    if (DENY.test(k) || typeof v === 'function') continue;
    out[k] = cell(v);
  }
  return out;
}

function addSheet(wb, name, docs) {
  const ws = wb.addWorksheet(name);
  const rows = (docs || []).map(rowOf);
  if (!rows.length) { ws.addRow(['Nothing is held under this heading.']); return; }
  const keys = [];
  rows.forEach((r) => Object.keys(r).forEach((k) => { if (!keys.includes(k)) keys.push(k); }));
  ws.columns = keys.map((k) => ({ header: humanize(k), key: k, width: Math.min(48, Math.max(14, humanize(k).length + 4)) }));
  rows.forEach((r) => ws.addRow(r));
  ws.getRow(1).font = { bold: true };
  ws.views = [{ state: 'frozen', ySplit: 1 }];
}

async function buildDataCopy(clientId, { requestedBy = '' } = {}) {
  const Client = require('../models/Client');
  const client = await Client.findOne({ clientId }).lean();
  if (!client) return null;
  const Card = require('../models/Card');
  const CardRequest = require('../models/CardRequest');
  const MagicPosterOrder = require('../models/MagicPosterOrder');
  const ClientAddress = require('../models/ClientAddress');
  const Contact = require('../models/Contact');
  const ArLayout = require('../models/ArLayout');
  const MagicBusinessCard = require('../models/MagicBusinessCard');
  const SupportTicket = require('../models/SupportTicket');
  const ChatMessage = require('../models/ChatMessage');
  const [cards, cardOrders, posterOrders, addresses, contacts, layouts, magicCards, tickets, chats] = await Promise.all([
    Card.find({ clientId }).lean(),
    CardRequest.find({ clientId }).lean(),
    MagicPosterOrder.find({ clientId }).lean(),
    ClientAddress.find({ clientId }).lean(),
    Contact.find({ clientId }).lean(),
    ArLayout.find({ clientId }).lean(),
    MagicBusinessCard.find({ clientId }).lean(),
    SupportTicket.find({ clientId }).lean(),
    ChatMessage.find({ clientId }).lean(),
  ]);

  const wb = new ExcelJS.Workbook();
  wb.created = new Date();
  const readme = wb.addWorksheet('About this file');
  readme.columns = [{ width: 110 }];
  [
    'A copy of your personal data held by HuntsTAG',
    `Customer ID: ${client.clientId}`,
    `Prepared on: ${new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })} (India time)`,
    requestedBy ? `Prepared by: ${requestedBy}` : '',
    '',
    'Each sheet (tab) lists one kind of data: your profile, consent record, cards, orders, addresses, contacts you saved, AR layouts, support tickets and chat messages.',
    'Dates are in UTC. Long lists inside one cell are written as plain text in brackets.',
    'Not included: your password (we only keep a one-way scrambled form that nobody can read), one-time codes and security tokens, and our own internal staff notes.',
    'Paid orders and their invoices are kept as accounting records as the law requires.',
    'To correct or delete anything, raise a request from Dashboard > Privacy & consent. We answer within 90 days.',
  ].forEach((t, i) => { const r = readme.addRow([t]); if (i === 0) r.font = { bold: true, size: 14 }; r.alignment = { wrapText: true, vertical: 'top' }; });

  const { consentAcceptedAt, adultConfirmed, consentSource } = client;
  addSheet(wb, 'Profile', [client]);
  addSheet(wb, 'Consent', [{ privacyPolicyAcceptedAt: consentAcceptedAt || null, confirmedAge18OrOlder: !!adultConfirmed, howGiven: consentSource || (consentAcceptedAt ? 'unknown' : 'not recorded') }]);
  addSheet(wb, 'Cards', cards);
  addSheet(wb, 'Card orders', cardOrders);
  addSheet(wb, 'Poster orders', posterOrders);
  addSheet(wb, 'Addresses', addresses);
  addSheet(wb, 'Contacts', contacts);
  addSheet(wb, 'AR layouts', layouts);
  addSheet(wb, 'Magic cards', magicCards);
  addSheet(wb, 'Support tickets', tickets.flatMap((t) => (t.messages || []).map((m, i) => ({ ticketNumber: t.ticketNumber, subject: t.subject, category: t.category, status: t.status, ticketRaisedAt: t.createdAt, messageNo: i + 1, from: m.from === 'admin' ? 'Support team' : 'You', sentAt: m.at, message: m.text }))));
  addSheet(wb, 'Chat messages', chats);
  return { buffer: Buffer.from(await wb.xlsx.writeBuffer()), client };
}

module.exports = { buildDataCopy };
