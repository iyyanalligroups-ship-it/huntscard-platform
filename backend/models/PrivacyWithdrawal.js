const mongoose = require('mongoose');

// A record that a person withdrew their consent (DPDP Rule 3) and their data was deleted. The account and its
// data are gone by then, so this keeps only what the admins need to see and prove: WHO (the customer id, which no
// longer points at anything) and WHEN, and how much was removed. No name, phone or email is kept on purpose --
// keeping them after a withdrawal would defeat the withdrawal. deleteClientData() does not touch this collection.
const PrivacyWithdrawalSchema = new mongoose.Schema(
  {
    clientId: { type: String, required: true, index: true },
    withdrawnAt: { type: Date, default: Date.now, index: true },
    // pending = account closed, data still held until purgeAt (an admin can restore it); deleted = data erased;
    // restored = an admin brought the account back before purgeAt.
    status: { type: String, enum: ['pending', 'restored', 'deleted'], default: 'deleted', index: true },
    purgeAt: { type: Date, default: null, index: true },
    deletedAt: { type: Date, default: null },
    restoredAt: { type: Date, default: null },
    restoredBy: { type: String, default: null },
    removed: { type: mongoose.Schema.Types.Mixed, default: {} }, // what was deleted, by kind (counts)
    keptPaidOrders: { type: Boolean, default: true }, // paid orders stay as accounting records (GST invoices)
    seenByAdmin: { type: Boolean, default: false, index: true },
    seenAt: { type: Date, default: null },
    seenBy: { type: String, default: null },
  },
  { timestamps: true }
);

module.exports = mongoose.model('PrivacyWithdrawal', PrivacyWithdrawalSchema);
