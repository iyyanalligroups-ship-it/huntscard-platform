import { AppState } from 'react-native';
import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { api, clearSession, ensureFreshSession, markPasswordChanged, onUnauthorized, readSession, saveSession } from '../api/client.js';
import { forgetCallerId, refreshCallerIdToken } from '../native/callerId.js';
import { flushActivity, setActivityToken, startActivityTracking } from '../lib/activityTracker.js';

const AuthContext = createContext(null);

export function AuthProvider({ children }) {
  const [session, setSessionState] = useState(null);
  const [restoring, setRestoring] = useState(true);

  const signOut = useCallback(async () => {
    await flushActivity({ timeoutMs: 1500 }).catch(() => {}); // the last steps go out before the logout is reported
    await forgetCallerId(); // cancel this phone's caller-ID lookup token while the login is still valid
    await clearSession();
    setSessionState(null);
  }, []);

  // The activity tracker follows the login: it records only while a client is logged in.
  useEffect(() => { setActivityToken(session?.token || null); }, [session]);
  useEffect(() => startActivityTracking(), []);
  // Caller ID already switched on: renew the lookup token at every start so the 60-day one never runs out.
  useEffect(() => { if (session?.token) refreshCallerIdToken().catch(() => {}); }, [session?.clientId]);

  useEffect(() => {
    readSession().then((saved) => setSessionState(saved.token ? saved : null)).finally(() => setRestoring(false));
  }, []);

  // The login renews itself: when it is about to end (checked every minute and every time the app comes back to the front) it is swapped
  // for a new one; only when the server refuses (session too old) is the person taken back to sign in.
  useEffect(() => {
    if (!session?.token) return undefined;
    let alive = true;
    const check = () => ensureFreshSession().then((ok) => { if (alive && !ok) { clearSession().finally(() => setSessionState(null)); } }).catch(() => {});
    check();
    const timer = setInterval(check, 60 * 1000);
    const sub = AppState.addEventListener('change', (st) => { if (st === 'active') check(); });
    return () => { alive = false; clearInterval(timer); sub.remove(); };
  }, [session?.clientId]);

  useEffect(() => {
    onUnauthorized(() => setSessionState(null));
    return () => onUnauthorized(null);
  }, []);

  const acceptAuthResponse = useCallback(async (response) => {
    const next = {
      token: response.token,
      clientId: response.clientId,
      mustChangePassword: Boolean(response.mustChangePassword),
    };
    await saveSession(next);
    setSessionState(next);
  }, []);

  const value = useMemo(() => ({
    session,
    restoring,
    signIn: async (identifier, password) => acceptAuthResponse(await api.login(identifier, password)),
    signInWithOtp: async (phone, otp) => acceptAuthResponse(await api.verifyLoginOtp(phone, otp)),
    // Admin 'view as this client' hand-off (the website's /impersonate route).
    signInWithToken: async (token, clientId) => acceptAuthResponse({ token, clientId, mustChangePassword: false }),
    register: async (payload) => acceptAuthResponse(await api.register(payload)),
    completePasswordChange: async () => {
      await markPasswordChanged();
      setSessionState((current) => ({ ...current, mustChangePassword: false }));
    },
    signOut,
  }), [acceptAuthResponse, restoring, session, signOut]);

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  return useContext(AuthContext);
}
