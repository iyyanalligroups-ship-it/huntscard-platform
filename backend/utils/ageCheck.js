// Age check at sign-up (DPDP Rule 10): the Platform is for people who are 18 or older. The date of birth is used only to
// check the age at the moment of signing up; it is not stored.

/** Parses "YYYY-MM-DD" strictly. Returns { year, month, day } or null. */
function parseDateOfBirth(value) {
  if (typeof value !== "string") return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.trim());
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const d = new Date(Date.UTC(year, month - 1, day));
  // reject 2026-02-31 and the like: the date must come back unchanged
  if (d.getUTCFullYear() !== year || d.getUTCMonth() !== month - 1 || d.getUTCDate() !== day) return null;
  return { year, month, day };
}

/** Whole years between the date of birth and `now` (a Date). */
function ageOn(dob, now = new Date()) {
  let age = now.getUTCFullYear() - dob.year;
  const beforeBirthday = now.getUTCMonth() + 1 < dob.month || (now.getUTCMonth() + 1 === dob.month && now.getUTCDate() < dob.day);
  if (beforeBirthday) age -= 1;
  return age;
}

/**
 * "ok" (18 or older), "underage", or "invalid" (not a real date, in the future, or before 1900).
 */
function checkAdult(value, now = new Date()) {
  const dob = parseDateOfBirth(value);
  if (!dob || dob.year < 1900) return "invalid";
  const age = ageOn(dob, now);
  if (age < 0) return "invalid";
  return age >= 18 ? "ok" : "underage";
}

module.exports = { parseDateOfBirth, ageOn, checkAdult };
