const Client = require('../models/Client');
const PrivacyWithdrawal = require('../models/PrivacyWithdrawal');

// DPDP: withdrawing consent, with a short cooling-off period so a mistake (or a change of mind) can be undone.
//   1. The person withdraws: the account is CLOSED at once (login, tap page and cards stop) and the data is held.
//   2. For WITHDRAWAL_GRACE_DAYS (default 7) an admin can restore it from DPDP Register > Withdrawals.
//   3. After that everything is deleted for good (paid orders stay as accounting records), by the hourly purge.
// WITHDRAWAL_GRACE_DAYS=0 turns the cooling-off off: the data is deleted the moment the person withdraws.
const DAY_MS = 86400000;

function graceDays() {
  const n = Number(process.env.WITHDRAWAL_GRACE_DAYS);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : 7;
}

const isClosed = (client) => !!(client && client.withdrawalRequestedAt);

// The wording shown to someone trying to sign in to a closed account.
function closedMessage(client) {
  const when = client?.withdrawalPurgeAt ? new Date(client.withdrawalPurgeAt).toLocaleDateString('en-IN', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Asia/Kolkata' }) : '';
  return `This account was closed because you withdrew your consent.${when ? ` Its data will be deleted for good on ${when}.` : ''} To bring it back before then, contact support.`;
}

// Deletes everything (the final step). Returns what was removed.
async function eraseClient(client) {
  const { deleteClientData } = require('./clientCascade');
  const report = await deleteClientData(client, { keepPaidOrders: true });
  await Client.deleteOne({ _id: client._id });
  return report;
}

// The person withdrew. Returns { pending, purgeAt, withdrawal }.
async function requestWithdrawal(client) {
  const days = graceDays();
  if (days === 0) {
    const report = await eraseClient(client);
    const withdrawal = await PrivacyWithdrawal.create({ clientId: client.clientId, status: 'deleted', deletedAt: new Date(), removed: report, keptPaidOrders: true });
    return { pending: false, purgeAt: null, withdrawal };
  }
  const now = new Date();
  const purgeAt = new Date(now.getTime() + days * DAY_MS);
  await Client.updateOne({ _id: client._id }, { $set: { withdrawalRequestedAt: now, withdrawalPurgeAt: purgeAt } });
  const withdrawal = await PrivacyWithdrawal.create({ clientId: client.clientId, withdrawnAt: now, status: 'pending', purgeAt, keptPaidOrders: true });
  return { pending: true, purgeAt, withdrawal };
}

// Final delete of one pending withdrawal (due, or an admin chose "Delete now").
async function purgeWithdrawal(withdrawal) {
  const client = await Client.findOne({ clientId: withdrawal.clientId });
  let report = {};
  if (client && client.withdrawalRequestedAt) report = await eraseClient(client);
  // (a client that is already gone, or that was restored in the meantime, is not touched again)
  const done = await PrivacyWithdrawal.findOneAndUpdate(
    { _id: withdrawal._id, status: 'pending' },
    { $set: { status: 'deleted', deletedAt: new Date(), removed: report } },
    { new: true }
  );
  return done;
}

// Admin: bring the account back. Returns the updated record, or null when it is not pending any more.
async function restoreWithdrawal(withdrawal, adminEmail) {
  const client = await Client.findOne({ clientId: withdrawal.clientId });
  if (!client || !client.withdrawalRequestedAt) return null;
  const rec = await PrivacyWithdrawal.findOneAndUpdate(
    { _id: withdrawal._id, status: 'pending' },
    { $set: { status: 'restored', restoredAt: new Date(), restoredBy: String(adminEmail || 'admin') } },
    { new: true }
  );
  if (!rec) return null;
  await Client.updateOne({ _id: client._id }, { $set: { withdrawalRequestedAt: null, withdrawalPurgeAt: null } });
  return { rec, client };
}

// Deletes every withdrawal whose cooling-off period is over. Safe to run any time, and twice.
async function purgeDue(now = new Date()) {
  const due = await PrivacyWithdrawal.find({ status: 'pending', purgeAt: { $lte: now } }).limit(50);
  let purged = 0;
  for (const w of due) {
    try { if (await purgeWithdrawal(w)) purged += 1; } catch (err) { console.error('[withdrawal purge]', w.clientId, err.message); }
  }
  return purged;
}

let timer = null;
function startPurgeScheduler(everyMs = 60 * 60 * 1000) {
  if (timer) return;
  const run = () => purgeDue().then((n) => { if (n) console.log(`[withdrawal purge] deleted ${n} account(s) after the cooling-off period`); }).catch((err) => console.error('[withdrawal purge]', err.message));
  setTimeout(run, 30 * 1000).unref?.();
  timer = setInterval(run, everyMs);
  timer.unref?.();
}
function stopPurgeScheduler() { if (timer) { clearInterval(timer); timer = null; } }

module.exports = { graceDays, isClosed, closedMessage, requestWithdrawal, purgeWithdrawal, restoreWithdrawal, purgeDue, startPurgeScheduler, stopPurgeScheduler };
