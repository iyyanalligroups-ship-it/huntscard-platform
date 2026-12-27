// Caller ID ("who is calling me"): matching a phone number from an incoming call to a HuntsTAG account.
//
// Only people who switched "Show my name when I call someone" on, and who proved by SMS code that the number is theirs, can ever be
// found. The number is matched exactly (one indexed field), never by a suffix search, and nothing but the name and the profile id
// leaves the server.

// The 10-digit Indian mobile number inside what an incoming call reports: "+91 98765 43210", "09876543210", "919876543210" or
// "9876543210". Anything else (a foreign number, a short code, garbage) is null, so it can never match by its last digits.
function nationalNumber(raw) {
  const digits = String(raw == null ? '' : raw).replace(/\D/g, '');
  if (digits.length === 10) return digits;
  if (digits.length === 11 && digits.startsWith('0')) return digits.slice(1);
  if (digits.length === 12 && digits.startsWith('91')) return digits.slice(2);
  return null;
}

// { clientId, name } when exactly ONE open, opted-in account owns this number; otherwise null. "Not registered", "not opted in",
// "closed account" and "two accounts share the number" are deliberately indistinguishable to the caller of this function.
async function findCaller(Client, raw) {
  const ten = nationalNumber(raw);
  if (!ten) return null;
  const matches = await Client.find({
    callerIdOptIn: true,
    callerIdVerifiedPhone: ten,
    phone: ten, // the number on the account must still be the one that was verified
    blocked: { $ne: true },
    withdrawalRequestedAt: null,
  }).select('clientId fullName').limit(2);
  if (matches.length !== 1) return null;
  const name = String(matches[0].fullName || '').trim();
  if (!name) return null;
  return { clientId: matches[0].clientId, name };
}

function maskPhone(phone) {
  const d = String(phone || '').replace(/\D/g, '');
  return d.length >= 4 ? `${'•'.repeat(d.length - 2)}${d.slice(-2)}` : '';
}

module.exports = { nationalNumber, findCaller, maskPhone };
