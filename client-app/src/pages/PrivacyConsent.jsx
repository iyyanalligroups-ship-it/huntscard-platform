import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api, clearSession } from '../api.js';
import ThemedSelect from '../components/ThemedSelect.jsx';

// Dashboard > Privacy & consent (DPDP Rules 3 and 14): see your consent, read how your data is used, ask for a copy,
// a correction or deletion, and withdraw consent. English only.
const REQUESTS = [
  { value: 'copy', label: 'Send me a copy of my data', wording: 'a copy of my personal data' },
  { value: 'correct', label: 'Correct my data', wording: 'correction of my personal data' },
  { value: 'erase', label: 'Delete my data', wording: 'deletion of my personal data' },
];

export default function PrivacyConsent() {
  const navigate = useNavigate();
  const [accepted, setAccepted] = useState(undefined); // undefined while loading
  const [kind, setKind] = useState('copy');
  const [details, setDetails] = useState('');
  const [requestBusy, setRequestBusy] = useState(false);
  const [requestMessage, setRequestMessage] = useState('');
  const [requestError, setRequestError] = useState('');
  const [password, setPassword] = useState('');
  const [graceDays, setGraceDays] = useState(7); // how long a withdrawn account can still be restored (0 = deleted at once)
  const [withdrawBusy, setWithdrawBusy] = useState(false);
  const [withdrawError, setWithdrawError] = useState('');

  useEffect(() => {
    api.getProfile().then((p) => { setAccepted(p.consentAcceptedAt || null); if (typeof p.withdrawalGraceDays === 'number') setGraceDays(p.withdrawalGraceDays); }).catch(() => setAccepted(null));
  }, []);

  async function sendRequest(e) {
    e.preventDefault();
    setRequestError('');
    setRequestMessage('');
    const chosen = REQUESTS.find((r) => r.value === kind);
    if (kind === 'correct' && details.trim().length < 10) {
      setRequestError('Write what is wrong and what it should be.');
      return;
    }
    setRequestBusy(true);
    try {
      await api.createTicket({
        category: 'account',
        subject: `Data request: ${chosen.wording}`.slice(0, 120),
        description: `DATA REQUEST (DPDP): I ask for ${chosen.wording}.${details.trim() ? `\n\n${details.trim()}` : ''}`.slice(0, 2000),
      });
      setRequestMessage('Request sent. We answer within 90 days.');
      setDetails('');
    } catch (err) {
      setRequestError(err.message);
    } finally {
      setRequestBusy(false);
    }
  }

  async function withdraw(e) {
    e.preventDefault();
    setWithdrawError('');
    if (!password) {
      setWithdrawError('Enter your current password to confirm.');
      return;
    }
    const sure = window.confirm(
      graceDays > 0
        ? `Withdraw your consent? Your account is closed right away. Your profile, cards, contacts and files are deleted for good after ${graceDays} days. If you change your mind before then, contact support and we can bring it back. After that it cannot be undone. Paid orders are kept as accounting records.`
        : 'Withdraw your consent? We will stop using your data, delete your profile, cards, contacts and files, and close your account. Paid orders are kept as accounting records. This cannot be undone.'
    );
    if (!sure) return;
    setWithdrawBusy(true);
    try {
      const r = await api.withdrawConsent(password);
      if (r && r.pending && r.purgeAt) {
        // tell them now: they are about to be signed out
        const until = new Date(r.purgeAt).toLocaleDateString('en-IN', { day: 'numeric', month: 'long', year: 'numeric' });
        window.alert(`Your account is closed.\n\nYou have ${graceDays} days to get it back. Contact support before ${until} and we can restore it. After that date your data is deleted for good and cannot be recovered.`);
      }
      clearSession();
      navigate('/', { replace: true });
    } catch (err) {
      setWithdrawError(err.message);
    } finally {
      setWithdrawBusy(false);
    }
  }

  return (
    <div>
      <h1>Privacy &amp; consent</h1>
      <p className="subtitle">How your data is used, and your choices.</p>

      <div className="card" style={{ marginTop: 16 }}>
        <h2 style={{ fontSize: 16, margin: '0 0 6px' }}>Your consent</h2>
        <p className="hint" style={{ margin: 0 }}>
          {accepted === undefined
            ? 'Checking…'
            : accepted
              ? `Privacy Policy accepted on ${new Date(accepted).toLocaleDateString('en-IN', { day: 'numeric', month: 'long', year: 'numeric' })}.`
              : 'No acceptance recorded yet. You will see a banner on the dashboard to accept.'}
        </p>
        <p style={{ margin: '10px 0 0' }}>
          <Link to="/privacy-policy" target="_blank">Read the Privacy Policy</Link>
        </p>
      </div>

      <div className="card" style={{ marginTop: 20 }}>
        <h2 style={{ fontSize: 16, margin: '0 0 6px' }}>How we use your data</h2>
        <ul className="hint" style={{ margin: 0, paddingLeft: 18, display: 'grid', gap: 6 }}>
          <li>Name, phone number and email: to create and run your account and card, verify you and contact you about it.</li>
          <li>Details you put on your card (company, photo, links): shown to people who tap or scan your card.</li>
          <li>Your contacts and their photos: kept private to your account.</li>
          <li>Delivery address and orders: to deliver your order and keep accounting records.</li>
        </ul>
      </div>

      <form className="card" style={{ marginTop: 20 }} onSubmit={sendRequest}>
        <h2 style={{ fontSize: 16, margin: '0 0 6px' }}>Request my data</h2>
        <p className="hint" style={{ margin: '0 0 12px' }}>
          Ask for a copy, a correction or deletion. We answer within 90 days and send your data only to the phone number or email on your account.
        </p>
        {requestError && <div className="error-banner">{requestError}</div>}
        {requestMessage && <div className="hint" style={{ marginBottom: 12, color: 'var(--accent)' }}>{requestMessage}</div>}
        <div className="field">
          <label htmlFor="requestKind">What do you need?</label>
          <ThemedSelect id="requestKind" value={kind} onChange={setKind} ariaLabel="What do you need?" options={REQUESTS.map((r) => ({ value: r.value, label: r.label }))} />
        </div>
        <div className="field">
          <label htmlFor="requestDetails">{kind === 'correct' ? 'What should be corrected? *' : 'Anything we should know? (optional)'}</label>
          <textarea id="requestDetails" rows={3} maxLength={1800} value={details} onChange={(e) => setDetails(e.target.value)} />
        </div>
        <button type="submit" style={{ width: 'auto' }} disabled={requestBusy}>{requestBusy ? 'Sending…' : 'Send request'}</button>
      </form>

      <form className="card" style={{ marginTop: 20 }} onSubmit={withdraw}>
        <h2 style={{ fontSize: 16, margin: '0 0 6px' }}>Withdraw consent</h2>
        <p className="hint" style={{ margin: '0 0 12px' }}>
          {graceDays > 0
            ? `If you withdraw your consent we stop using your personal data and close your account right away. Your profile, cards, contacts and uploaded files are deleted for good after ${graceDays} days. If you change your mind before then, contact support and we can bring your account back. After that it cannot be undone. Paid orders stay as accounting records.`
            : 'If you withdraw your consent we stop using your personal data and close your account. Your profile, cards, contacts and uploaded files are deleted. Paid orders stay as accounting records. This cannot be undone.'}
        </p>
        {withdrawError && <div className="error-banner">{withdrawError}</div>}
        <div className="field">
          <label htmlFor="withdrawPassword">Current password</label>
          <input id="withdrawPassword" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />
        </div>
        <button type="submit" style={{ width: 'auto' }} disabled={withdrawBusy}>{withdrawBusy ? 'Working…' : 'Withdraw consent and close account'}</button>
      </form>
    </div>
  );
}
