import { useEffect, useState } from 'react';
import { Eye, EyeOff } from 'lucide-react';
import { api } from '../api.js';
import CallerIdCard from '../components/CallerIdCard.jsx';
import SetupStatus from '../components/SetupStatus.jsx';
import { validateNewPassword, MIN_PASSWORD_LENGTH } from '../utils/passwordRules.js';

export default function Settings() {
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);
  const [saving, setSaving] = useState(false);
  const [showCurrent, setShowCurrent] = useState(false);
  const [showNew, setShowNew] = useState(false);
  const [showConfirm, setShowConfirm] = useState(false);

  // Card status -- pause/unpause the public profile (see routes/public.js's
  // cardActive checks). Fetched independently of the password form above,
  // since this page had no other reason to load the profile before.
  const [cardActive, setCardActive] = useState(null); // null while loading
  const [cardStatusError, setCardStatusError] = useState('');
  const [cardStatusBusy, setCardStatusBusy] = useState(false);

  // Individual physical cards -- distinct from the whole-profile toggle
  // above. A client can have several cards (see backend/models/Card.js);
  // this lists them (number, type, active) with a per-card deactivate.
  // Never shows a password -- that's admin-only.
  const [cards, setCards] = useState(null); // null while loading
  const [cardsError, setCardsError] = useState('');
  const [busyCardNumber, setBusyCardNumber] = useState(null);

  useEffect(() => {
    api
      .getProfile()
      .then((p) => setCardActive(p.cardActive !== false))
      .catch(() => {});
    api
      .getMyCards()
      .then(setCards)
      .catch((err) => setCardsError(err.message));
  }, []);

  async function handleToggleCard(card) {
    setCardsError('');
    if (card.active) {
      const confirmed = window.confirm(
        `Deactivate card #${card.cardNumber}? Anyone who taps or scans THIS specific physical card will see a "card deactivated" message until you turn it back on.`
      );
      if (!confirmed) return;
    }
    setBusyCardNumber(card.cardNumber);
    try {
      const updated = card.active ? await api.pauseMyCard(card.cardNumber) : await api.unpauseMyCard(card.cardNumber);
      setCards((prev) => prev.map((c) => (c.cardNumber === card.cardNumber ? updated : c)));
    } catch (err) {
      setCardsError(err.message);
    } finally {
      setBusyCardNumber(null);
    }
  }

  async function handleSubmit(e) {
    e.preventDefault();
    setError('');
    setSaved(false);

    const problem = validateNewPassword(newPassword, confirmPassword);
    if (problem) {
      setError(problem);
      return;
    }

    setSaving(true);
    try {
      await api.changePassword(currentPassword, newPassword);
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      setSaved(true);
    } catch (err) {
      setError(err.message);
    } finally {
      setSaving(false);
    }
  }

  async function handleTogglePause() {
    setCardStatusError('');
    if (cardActive) {
      const confirmed = window.confirm(
        'Deactivate your card? Anyone who taps or scans it will see a "card deactivated" message until you turn it back on.'
      );
      if (!confirmed) return;
    }
    setCardStatusBusy(true);
    try {
      if (cardActive) {
        await api.pauseCard();
        setCardActive(false);
      } else {
        await api.unpauseCard();
        setCardActive(true);
      }
    } catch (err) {
      setCardStatusError(err.message);
    } finally {
      setCardStatusBusy(false);
    }
  }

  return (
    <div>
      <h1>Settings</h1>
      <p className="subtitle">Change your password whenever you like.</p>

      {error && <div className="error-banner">{error}</div>}
      {saved && !error && (
        <div className="hint" style={{ marginBottom: 16, color: 'var(--accent)' }}>
          Password updated.
        </div>
      )}

      <CallerIdCard variant="card" />
      <SetupStatus />

      <form className="card" style={{ marginTop: 20 }} onSubmit={handleSubmit}>
        <div className="field">
          <label htmlFor="currentPassword">Current password</label>
          <div className="password-input-wrap">
            <input
              id="currentPassword"
              placeholder="Enter your current password"
              type={showCurrent ? 'text' : 'password'}
              autoComplete="current-password"
              value={currentPassword}
              onChange={(e) => setCurrentPassword(e.target.value)}
              required
            />
            <button type="button" className="password-eye-btn" onClick={() => setShowCurrent((v) => !v)} aria-label={showCurrent ? 'Hide' : 'Show'}>
              {showCurrent ? <EyeOff size={16} /> : <Eye size={16} />}
            </button>
          </div>
        </div>
        <div className="field">
          <label htmlFor="newPassword">New password</label>
          <div className="password-input-wrap">
            <input
              id="newPassword"
              placeholder="Enter a new password"
              type={showNew ? 'text' : 'password'}
              autoComplete="new-password"
              minLength={MIN_PASSWORD_LENGTH}
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
              required
            />
            <button type="button" className="password-eye-btn" onClick={() => setShowNew((v) => !v)} aria-label={showNew ? 'Hide' : 'Show'}>
              {showNew ? <EyeOff size={16} /> : <Eye size={16} />}
            </button>
          </div>
          <p className="hint" style={{ marginBottom: 0 }}>At least {MIN_PASSWORD_LENGTH} characters.</p>
        </div>
        <div className="field">
          <label htmlFor="confirmPassword">Confirm new password</label>
          <div className="password-input-wrap">
            <input
              id="confirmPassword"
              placeholder="Re-enter the new password"
              type={showConfirm ? 'text' : 'password'}
              autoComplete="new-password"
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
              required
            />
            <button type="button" className="password-eye-btn" onClick={() => setShowConfirm((v) => !v)} aria-label={showConfirm ? 'Hide' : 'Show'}>
              {showConfirm ? <EyeOff size={16} /> : <Eye size={16} />}
            </button>
          </div>
        </div>
        <button type="submit" disabled={saving}>
          {saving ? 'Saving…' : 'Update password'}
        </button>
      </form>

      {cardActive !== null && (
        <div className="card" style={{ marginTop: 20 }}>
          <h2 style={{ fontSize: 16, margin: '0 0 6px' }}>Card status</h2>
          <p className="hint" style={{ margin: '0 0 14px' }}>
            {cardActive
              ? 'Your card is active. Anyone who taps or scans it sees your live profile.'
              : 'Your card is deactivated. Anyone who taps or scans it sees a "card deactivated" message -- your profile, vCard, and AR experience are all hidden until you turn it back on.'}
          </p>
          {cardStatusError && <div className="error-banner">{cardStatusError}</div>}
          <button
            type="button"
            className={cardActive ? 'secondary' : undefined}
            style={{ width: 'auto' }}
            onClick={handleTogglePause}
            disabled={cardStatusBusy}
          >
            {cardStatusBusy ? 'Saving…' : cardActive ? 'Deactivate card' : 'Reactivate card'}
          </button>
        </div>
      )}

      {cards !== null && cards.length > 0 && (
        <div className="card" style={{ marginTop: 20 }}>
          <h2 style={{ fontSize: 16, margin: '0 0 6px' }}>Your cards</h2>
          <p className="hint" style={{ margin: '0 0 14px' }}>
            Each physical card you've been issued, listed separately -- deactivating one only affects that specific
            card, not the others.
          </p>
          {cardsError && <div className="error-banner">{cardsError}</div>}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            {cards.map((card) => (
              <div
                key={card.cardNumber}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 12,
                  padding: '10px 14px',
                  borderRadius: 'var(--radius)',
                  border: '1px solid var(--panel-border)',
                }}
              >
                <div>
                  <div style={{ fontWeight: 700 }}>
                    Card #{card.cardNumber}
                    {!card.active && (
                      <span style={{ marginLeft: 8, fontSize: 11, fontWeight: 700, color: 'var(--danger, #e5484d)' }}>DEACTIVATED</span>
                    )}
                  </div>
                  <div className="hint" style={{ margin: '2px 0 0' }}>
                    {card.planName || card.cardType || 'No plan set'} · {card.encoded ? 'Encoded' : 'Not yet encoded'}
                  </div>
                </div>
                <button
                  type="button"
                  className={card.active ? 'secondary' : undefined}
                  style={{ width: 'auto', fontSize: 12, padding: '6px 12px' }}
                  onClick={() => handleToggleCard(card)}
                  disabled={busyCardNumber === card.cardNumber}
                >
                  {busyCardNumber === card.cardNumber ? 'Saving…' : card.active ? 'Deactivate' : 'Reactivate'}
                </button>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
