const express = require('express');
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { rateLimit } = require('express-rate-limit');
const { nanoid } = require('nanoid');
const { requireAuth } = require('../middleware/auth');
const Client = require('../models/Client');
const { sendSms } = require('../utils/sms');
const { nationalNumber, findCaller, maskPhone } = require('../utils/callerId');

const router = express.Router();

const OTP_TTL_MS = 10 * 60 * 1000;
const OTP_MAX_ATTEMPTS = 5;
const OTP_COOLDOWN_MS = 45 * 1000;
const LOOKUP_TOKEN_DAYS = 60;

const byAccount = (req) => String(req.user?.clientId || req.callerLookup?.clientId || 'anon');
const tooMany = (message) => (req, res) => res.status(429).json({ error: message });
const limiter = (windowMs, limit, message, keyGenerator) => rateLimit({
  windowMs, limit, standardHeaders: true, legacyHeaders: false, keyGenerator, handler: tooMany(message),
});
const otpRequestLimit = limiter(60 * 60 * 1000, 5, 'Too many codes requested. Try again later.', byAccount);
const otpVerifyLimit = limiter(15 * 60 * 1000, 10, 'Too many attempts. Try again later.', byAccount);
const lookupBurstLimit = limiter(60 * 1000, 20, 'Too many lookups.', byAccount);
const lookupDayLimit = limiter(24 * 60 * 60 * 1000, 500, 'Too many lookups today.', byAccount);

function openClientQuery(clientId) {
  return Client.findOne({ clientId, blocked: { $ne: true }, withdrawalRequestedAt: null });
}

// GET /api/caller-id/status -- is "show my name" on, and is the number on the account the one that was verified
router.get('/status', requireAuth, async (req, res) => {
  try {
    const client = await Client.findOne({ clientId: req.user.clientId }).select('phone callerIdOptIn callerIdVerifiedPhone callerIdPopupStyle');
    if (!client) return res.status(404).json({ error: 'Account not found' });
    const phone = nationalNumber(client.phone);
    res.json({
      optIn: Boolean(client.callerIdOptIn && phone && client.callerIdVerifiedPhone === phone),
      phone: maskPhone(client.phone),
      hasPhone: Boolean(phone),
      popupStyle: client.callerIdPopupStyle === 'full' ? 'full' : 'classic',
    });
  } catch (err) {
    res.status(500).json({ error: 'Could not read the caller ID setting' });
  }
});

// POST /api/caller-id/otp/request -- sends a code by SMS to the number on the account; turning "show my name" on needs it, so nobody
// can publish a number that is not theirs.
router.post('/otp/request', requireAuth, otpRequestLimit, async (req, res) => {
  try {
    const client = await Client.findOne({ clientId: req.user.clientId });
    if (!client) return res.status(404).json({ error: 'Account not found' });
    const phone = nationalNumber(client.phone);
    if (!phone) return res.status(400).json({ error: 'Add a valid 10-digit phone number to your profile first.' });
    const recent = client.callerIdOtpLastSentAt && Date.now() - client.callerIdOtpLastSentAt.getTime() < OTP_COOLDOWN_MS;
    if (!recent) {
      const otp = crypto.randomInt(100000, 1000000).toString();
      client.callerIdOtpHash = await bcrypt.hash(otp, 10);
      client.callerIdOtpExpiresAt = new Date(Date.now() + OTP_TTL_MS);
      client.callerIdOtpAttempts = 0;
      client.callerIdOtpLastSentAt = new Date();
      await client.save();
      // The exact DLT-registered wording used by the login OTP -- other text is rejected by the SMS gateway.
      await sendSms(phone, `Your OTP for login/verification is ${otp}. Please do not share this with anyone. – HUNTSWORLD`);
    }
    res.json({ ok: true, phone: maskPhone(phone) });
  } catch (err) {
    console.error('[caller-id/otp/request]', err);
    res.status(500).json({ error: 'Could not send the code' });
  }
});

// POST /api/caller-id/enable { otp } -- the SMS code proves the number is theirs; from then on their name is shown to people they call.
router.post('/enable', requireAuth, otpVerifyLimit, async (req, res) => {
  try {
    const otp = String(req.body?.otp || '').trim();
    if (!/^\d{6}$/.test(otp)) return res.status(400).json({ error: 'Enter the 6-digit code.' });
    const client = await Client.findOne({ clientId: req.user.clientId });
    if (!client) return res.status(404).json({ error: 'Account not found' });
    const phone = nationalNumber(client.phone);
    if (!phone) return res.status(400).json({ error: 'Add a valid 10-digit phone number to your profile first.' });
    if (!client.callerIdOtpHash || !client.callerIdOtpExpiresAt || client.callerIdOtpExpiresAt < new Date()) {
      return res.status(400).json({ error: 'The code expired. Request a new one.' });
    }
    if (client.callerIdOtpAttempts >= OTP_MAX_ATTEMPTS) return res.status(429).json({ error: 'Too many wrong codes. Request a new one.' });
    if (!(await bcrypt.compare(otp, client.callerIdOtpHash))) {
      client.callerIdOtpAttempts += 1;
      await client.save();
      return res.status(401).json({ error: 'Incorrect code' });
    }
    client.callerIdOtpHash = null;
    client.callerIdOtpExpiresAt = null;
    client.callerIdOtpAttempts = 0;
    client.callerIdOptIn = true;
    client.callerIdVerifiedPhone = phone;
    client.callerIdOptInAt = new Date();
    await client.save();
    res.json({ ok: true, optIn: true, phone: maskPhone(phone) });
  } catch (err) {
    console.error('[caller-id/enable]', err);
    res.status(500).json({ error: 'Could not turn this on' });
  }
});

// POST /api/caller-id/disable -- stops showing the name at once.
router.post('/disable', requireAuth, async (req, res) => {
  try {
    await Client.updateOne({ clientId: req.user.clientId }, { $set: { callerIdOptIn: false, callerIdVerifiedPhone: null } });
    res.json({ ok: true, optIn: false });
  } catch (err) {
    res.status(500).json({ error: 'Could not turn this off' });
  }
});

// POST /api/caller-id/enroll -- gives THIS phone a lookup-only token. The call-screening service runs while the app is closed, so it
// cannot use the 1-hour login token; this one only works for /lookup, lasts 60 days and is cancelled by /revoke.
router.post('/enroll', requireAuth, async (req, res) => {
  try {
    const client = await openClientQuery(req.user.clientId).select('clientId callerIdTid');
    if (!client) return res.status(404).json({ error: 'Account not found' });
    if (!client.callerIdTid) {
      client.callerIdTid = nanoid(16);
      await client.save();
    }
    const token = jwt.sign({ type: 'caller-lookup', clientId: client.clientId, tid: client.callerIdTid }, process.env.JWT_SECRET, { expiresIn: `${LOOKUP_TOKEN_DAYS}d` });
    res.json({ token, expiresInDays: LOOKUP_TOKEN_DAYS });
  } catch (err) {
    res.status(500).json({ error: 'Could not set up caller ID on this phone' });
  }
});

// POST /api/caller-id/revoke -- cancels every lookup token of this account (logout, or "identify callers" switched off).
router.post('/revoke', requireAuth, async (req, res) => {
  try {
    await Client.updateOne({ clientId: req.user.clientId }, { $set: { callerIdTid: null } });
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: 'Could not revoke' });
  }
});

async function requireLookupToken(req, res, next) {
  try {
    const header = req.headers.authorization || '';
    const raw = header.startsWith('Bearer ') ? header.slice(7) : '';
    const payload = jwt.verify(raw, process.env.JWT_SECRET);
    if (payload.type !== 'caller-lookup' || !payload.tid) return res.status(403).json({ error: 'Not allowed' });
    const client = await openClientQuery(payload.clientId).select('clientId callerIdTid');
    if (!client || !client.callerIdTid || client.callerIdTid !== payload.tid) return res.status(401).json({ error: 'Not allowed', code: 'TOKEN_INVALID' });
    req.callerLookup = { clientId: client.clientId };
    next();
  } catch (err) {
    res.status(401).json({ error: 'Not allowed', code: 'TOKEN_INVALID' });
  }
}

// POST /api/caller-id/popup-style { style: 'classic' | 'full' } -- how the popup looks on this person's phone(s) when a member calls
router.post('/popup-style', requireAuth, async (req, res) => {
  try {
    const style = req.body?.style;
    if (style !== 'classic' && style !== 'full') return res.status(400).json({ error: 'style must be classic or full' });
    const result = await Client.updateOne({ clientId: req.user.clientId }, { $set: { callerIdPopupStyle: style } });
    if (!result.matchedCount) return res.status(404).json({ error: 'Account not found' });
    res.json({ ok: true, popupStyle: style });
  } catch (err) {
    res.status(500).json({ error: 'Could not save the popup style' });
  }
});

// POST /api/caller-id/lookup { number } -- the number goes in the body (not the URL) so it never lands in access logs.
// { found: true, name, clientId } or { found: false } -- the same answer for "not registered" and "not showing their name".
router.post('/lookup', requireLookupToken, lookupBurstLimit, lookupDayLimit, async (req, res) => {
  try {
    const found = await findCaller(Client, req.body?.number);
    res.set('Cache-Control', 'no-store');
    if (!found || found.clientId === req.callerLookup.clientId) return res.json({ found: false });
    // the popup look chosen by the person being called (the token's owner), so a change on the website applies to the next call
    const me = await Client.findOne({ clientId: req.callerLookup.clientId }).select('callerIdPopupStyle');
    res.json({ found: true, name: found.name, clientId: found.clientId, popupStyle: me?.callerIdPopupStyle === 'full' ? 'full' : 'classic' });
  } catch (err) {
    res.status(500).json({ error: 'Lookup failed' });
  }
});

module.exports = router;
