import { useCallback, useEffect, useSyncExternalStore } from 'react';
import { api } from '../api/client.js';
import { useAuth } from '../auth/AuthContext.js';

// Hearts on Magic Poster / Street Art pieces. Hearts belong to the account, so a logged-out visitor is sent to the
// Login screen instead. One store keeps every heart on screen in step (a card and its detail page agree) and updates
// at once, then settles on what the server says.
let liked = new Set();
const counts = new Map();
const listeners = new Set();
let version = 0;
let loadedFor = null;

const emit = () => { version += 1; listeners.forEach((fn) => fn()); };
const subscribe = (fn) => { listeners.add(fn); return () => listeners.delete(fn); };

// The server wants some visitor id; an account's hearts are matched by the account, so a stable id from it is enough.
export const visitorIdFor = (clientId) => `app_${String(clientId || 'member').replace(/[^A-Za-z0-9_-]/g, '')}`.slice(0, 64).padEnd(8, '0');

function load(session, force = false) {
  const key = session?.clientId || null;
  if (!session) { if (loadedFor !== null) { liked = new Set(); loadedFor = null; emit(); } return; }
  if (loadedFor === key && !force) return;
  loadedFor = key;
  api.getLikedPosters(visitorIdFor(session.clientId))
    .then((r) => { liked = new Set((r?.ids || []).map(String)); emit(); })
    .catch(() => { loadedFor = null; });
}

// Every piece id this account has hearted (refreshes whenever the screen opens).
export function useLikedIds() {
  const { session } = useAuth();
  useSyncExternalStore(subscribe, () => version);
  useEffect(() => { load(session, true); }, [session]);
  return liked;
}

// The heart for one piece: { liked, count, toggle }. `piece.likeCount` is what the list API sent.
export function usePosterLike(piece, navigation) {
  const { session } = useAuth();
  useSyncExternalStore(subscribe, () => version);
  useEffect(() => { load(session); }, [session]);
  const id = String(piece._id);
  const base = counts.has(id) ? counts.get(id) : piece.likeCount || 0;

  const toggle = useCallback(async () => {
    if (!session) { navigation?.navigate('Login'); return; }
    const next = !liked.has(id);
    const before = counts.has(id) ? counts.get(id) : piece.likeCount || 0;
    next ? liked.add(id) : liked.delete(id);
    counts.set(id, Math.max(0, before + (next ? 1 : -1)));
    emit();
    try {
      const r = await api.setPosterLike(id, visitorIdFor(session.clientId), next);
      counts.set(id, r.likes);
      r.liked ? liked.add(id) : liked.delete(id);
    } catch {
      next ? liked.delete(id) : liked.add(id);
      counts.set(id, before);
    }
    emit();
  }, [session, id, piece.likeCount, navigation]);

  return { liked: liked.has(id), count: base, toggle };
}
