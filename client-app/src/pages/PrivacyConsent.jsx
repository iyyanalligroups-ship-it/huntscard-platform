import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api, clearSession } from '../api.js';

// Dashboard > Privacy & consent (DPDP Rules 3 and 14): see your consent, read how your data is used, ask for a copy,
// a correction or deletion, and withdraw consent. English first, then Hindi.
const REQUESTS = [
  { value: 'copy', label: 'Send me a copy of my data / मेरे डेटा की प्रति भेजें', wording: 'a copy of my personal data' },
  { value: 'correct', label: 'Correct my data / मेरा डेटा सुधारें', wording: 'correction of my personal data' },
  { value: 'erase', label: 'Delete my data / मेरा डेटा हटाएँ', wording: 'deletion of my personal data' },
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
  const [withdrawBusy, setWithdrawBusy] = useState(false);
  const [withdrawError, setWithdrawError] = useState('');

  useEffect(() => {
    api.getProfile().then((p) => setAccepted(p.consentAcceptedAt || null)).catch(() => setAccepted(null));
  }, []);

  async function sendRequest(e) {
    e.preventDefault();
    setRequestError('');
    setRequestMessage('');
    const chosen = REQUESTS.find((r) => r.value === kind);
    if (kind === 'correct' && details.trim().length < 10) {
      setRequestError('Write what is wrong and what it should be. / बताएँ कि क्या गलत है और क्या होना चाहिए।');
      return;
    }
    setRequestBusy(true);
    try {
      await api.createTicket({
        category: 'account',
        subject: `Data request: ${chosen.wording}`.slice(0, 120),
        description: `DATA REQUEST (DPDP): I ask for ${chosen.wording}.${details.trim() ? `\n\n${details.trim()}` : ''}`.slice(0, 2000),
      });
      setRequestMessage('Request sent. We answer within 90 days. / अनुरोध भेज दिया गया है। हम 90 दिनों के भीतर उत्तर देंगे।');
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
      setWithdrawError('Enter your current password to confirm. / पुष्टि के लिए अपना वर्तमान पासवर्ड डालें।');
      return;
    }
    const sure = window.confirm(
      'Withdraw your consent? We will stop using your data, delete your profile, cards, contacts and files, and close your account. Paid orders are kept as accounting records. This cannot be undone.\n\nसहमति वापस लें? हम आपके डेटा का उपयोग बंद कर देंगे, आपकी प्रोफ़ाइल, कार्ड, संपर्क और फ़ाइलें हटा देंगे और खाता बंद कर देंगे। भुगतान किए गए ऑर्डर लेखा रिकॉर्ड के रूप में रखे जाते हैं। इसे वापस नहीं किया जा सकता।'
    );
    if (!sure) return;
    setWithdrawBusy(true);
    try {
      await api.withdrawConsent(password);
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
      <p className="subtitle">How your data is used, and your choices. / आपका डेटा कैसे उपयोग होता है, और आपके विकल्प।</p>

      <div className="card" style={{ marginTop: 16 }}>
        <h2 style={{ fontSize: 16, margin: '0 0 6px' }}>Your consent / आपकी सहमति</h2>
        <p className="hint" style={{ margin: 0 }}>
          {accepted === undefined
            ? 'Checking…'
            : accepted
              ? `Privacy Policy accepted on ${new Date(accepted).toLocaleDateString('en-IN', { day: 'numeric', month: 'long', year: 'numeric' })}. / गोपनीयता नीति स्वीकार की गई।`
              : 'No acceptance recorded yet. You will see a banner on the dashboard to accept. / अभी तक कोई स्वीकृति दर्ज नहीं है।'}
        </p>
        <p style={{ margin: '10px 0 0' }}>
          <Link to="/privacy-policy" target="_blank">Read the Privacy Policy / गोपनीयता नीति पढ़ें</Link>
        </p>
      </div>

      <div className="card" style={{ marginTop: 20 }}>
        <h2 style={{ fontSize: 16, margin: '0 0 6px' }}>How we use your data / हम आपका डेटा कैसे उपयोग करते हैं</h2>
        <ul className="hint" style={{ margin: 0, paddingLeft: 18, display: 'grid', gap: 6 }}>
          <li>Name, phone number and email: to create and run your account and card, verify you and contact you about it. / नाम, फ़ोन नंबर और ईमेल: आपका खाता और कार्ड चलाने, आपको जाँचने और आपसे संपर्क करने के लिए।</li>
          <li>Details you put on your card (company, photo, links): shown to people who tap or scan your card. / आपके कार्ड पर डाली गई जानकारी: कार्ड टैप या स्कैन करने वालों को दिखती है।</li>
          <li>Your contacts and their photos: kept private to your account. / आपके संपर्क और उनकी फ़ोटो: केवल आपके खाते में निजी रहती हैं।</li>
          <li>Delivery address and orders: to deliver your order and keep accounting records. / डिलीवरी पता और ऑर्डर: ऑर्डर पहुँचाने और लेखा रिकॉर्ड रखने के लिए।</li>
        </ul>
      </div>

      <form className="card" style={{ marginTop: 20 }} onSubmit={sendRequest}>
        <h2 style={{ fontSize: 16, margin: '0 0 6px' }}>Request my data / मेरा डेटा माँगें</h2>
        <p className="hint" style={{ margin: '0 0 12px' }}>
          Ask for a copy, a correction or deletion. We answer within 90 days and send your data only to the phone number or email on your account.
          <br />
          प्रति, सुधार या हटाने का अनुरोध करें। हम 90 दिनों के भीतर उत्तर देते हैं और आपका डेटा केवल आपके खाते के फ़ोन नंबर या ईमेल पर भेजते हैं।
        </p>
        {requestError && <div className="error-banner">{requestError}</div>}
        {requestMessage && <div className="hint" style={{ marginBottom: 12, color: 'var(--accent)' }}>{requestMessage}</div>}
        <div className="field">
          <label htmlFor="requestKind">What do you need? / आपको क्या चाहिए?</label>
          <select id="requestKind" value={kind} onChange={(e) => setKind(e.target.value)}>
            {REQUESTS.map((r) => (
              <option key={r.value} value={r.value}>{r.label}</option>
            ))}
          </select>
        </div>
        <div className="field">
          <label htmlFor="requestDetails">{kind === 'correct' ? 'What should be corrected? *' : 'Anything we should know? (optional)'}</label>
          <textarea id="requestDetails" rows={3} maxLength={1800} value={details} onChange={(e) => setDetails(e.target.value)} />
        </div>
        <button type="submit" style={{ width: 'auto' }} disabled={requestBusy}>{requestBusy ? 'Sending…' : 'Send request / अनुरोध भेजें'}</button>
      </form>

      <form className="card" style={{ marginTop: 20 }} onSubmit={withdraw}>
        <h2 style={{ fontSize: 16, margin: '0 0 6px' }}>Withdraw consent / सहमति वापस लें</h2>
        <p className="hint" style={{ margin: '0 0 12px' }}>
          If you withdraw your consent we stop using your personal data and close your account. Your profile, cards, contacts and uploaded files are deleted. Paid orders stay as accounting records. This cannot be undone.
          <br />
          सहमति वापस लेने पर हम आपके व्यक्तिगत डेटा का उपयोग बंद कर देते हैं और आपका खाता बंद हो जाता है। आपकी प्रोफ़ाइल, कार्ड, संपर्क और अपलोड की गई फ़ाइलें हटा दी जाती हैं। भुगतान किए गए ऑर्डर लेखा रिकॉर्ड के रूप में रखे जाते हैं। इसे वापस नहीं किया जा सकता।
        </p>
        {withdrawError && <div className="error-banner">{withdrawError}</div>}
        <div className="field">
          <label htmlFor="withdrawPassword">Current password / वर्तमान पासवर्ड</label>
          <input id="withdrawPassword" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />
        </div>
        <button type="submit" style={{ width: 'auto' }} disabled={withdrawBusy}>{withdrawBusy ? 'Working…' : 'Withdraw consent and close account / सहमति वापस लें और खाता बंद करें'}</button>
      </form>
    </div>
  );
}
