// Timeouts and circuit breakers for calls to outside services (SMS gateway, mail server, push, Huntsworld, Razorpay, Google),
// so one slow or dead service cannot freeze the API.
//
//  - timeoutSignal(ms): an AbortSignal for fetch(); the call is cancelled after ms.
//  - getBreaker(name): a named circuit breaker shared by the whole process (sms, mail).
//  - smtpTimeouts(): connection limits for nodemailer.
//  - isNetworkFailure(err): true when the service could not be reached / did not answer (not "it refused my request").
//  - Razorpay gets a timeout only, never a breaker: a payment must not be refused by a guess.
//
// Settings (all optional): SMS_TIMEOUT_MS=10000  SMTP_TIMEOUT_MS=15000  PUSH_TIMEOUT_MS=10000  OUTBOUND_TIMEOUT_MS=15000
//                          RAZORPAY_TIMEOUT_MS=30000  BREAKER_FAILURES=5  BREAKER_OPEN_MS=30000

const { createBreaker } = require('./circuitBreaker');

const num = (value, fallback) => {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : fallback;
};

const timeoutSignal = (ms) => AbortSignal.timeout(ms);

function breakerOptions(env = process.env) {
  return { failureThreshold: num(env.BREAKER_FAILURES, 5), openMs: num(env.BREAKER_OPEN_MS, 30000) };
}

const shared = new Map();
function getBreaker(name, env = process.env) {
  if (!shared.has(name)) shared.set(name, createBreaker({ name, ...breakerOptions(env) }));
  return shared.get(name);
}

function smtpTimeouts(env = process.env) {
  const ms = num(env.SMTP_TIMEOUT_MS, 15000);
  return { connectionTimeout: ms, greetingTimeout: ms, socketTimeout: ms * 2 };
}

const NETWORK_CODES = new Set(['ETIMEDOUT', 'ESOCKET', 'ECONNECTION', 'ECONNREFUSED', 'ECONNRESET', 'EDNS', 'ENOTFOUND', 'EAI_AGAIN', 'ECONNABORTED', 'EHOSTUNREACH', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_SOCKET']);
function isNetworkFailure(err) {
  if (!err) return false;
  if (err.name === 'AbortError' || err.name === 'TimeoutError') return true;
  const codes = [err.code, err.cause && err.cause.code];
  return codes.some((c) => c && (NETWORK_CODES.has(c) || /network|unavailable|timeout|deadline/i.test(String(c))));
}

// Razorpay's SDK builds its own axios client; give it a timeout (it has none by default).
function withRazorpayTimeout(instance, env = process.env) {
  try {
    if (instance && instance.api && instance.api.rq) instance.api.rq.defaults.timeout = num(env.RAZORPAY_TIMEOUT_MS, 30000);
  } catch { /* if the SDK changes shape the client still works, just without the timeout */ }
  return instance;
}

module.exports = { timeoutSignal, getBreaker, smtpTimeouts, isNetworkFailure, withRazorpayTimeout, breakerOptions, num };
