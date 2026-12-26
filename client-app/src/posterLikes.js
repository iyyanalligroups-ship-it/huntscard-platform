import { useEffect, useSyncExternalStore } from 'react';
import { useOutletContext } from 'react-router-dom';
import { isLoggedIn } from './api.js';
import { api } from './api.js';

// Hearts on Magic Poster / Street Art pieces. No account is needed: the browser keeps a random visitor id, and
// the server stores one like per visitor per piece (the heart now asks a logged-out visitor to log in first). This tiny store keeps every heart on the page in step (a card
// and the detail page for the same piece show the same state) and updates at once, then confirms with the server.
const KEY = 'huntstag_poster_visitor';

function visitorId() {
  try {
    let id = localStorage.getItem(KEY);
    if (!id || !/^[A-Za-z0-9_-]{8,64}$/.test(id)) {
      id = (crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}${Math.random().toString(36).slice(2)}`).replace(/[^A-Za-z0-9_-]/g, '');
      localStorage.setItem(KEY, id);
    }
    return id;
  } catch {
    return null; // storage blocked: hearts still show, but cannot be saved
  }
}

let liked = new Set(); // piece ids this visitor has hearted
const counts = new Map(); // piece id -> latest like count we know about (from the server)
const listeners = new Set();
let version = 0;
let loaded = false;

function emit() {
  version += 1;
  listeners.forEach((fn) => fn());
}
const subscribe = (fn) => {
  listeners.add(fn);
  return () => listeners.delete(fn);
};

function loadMine(force = false) {
  if (loaded && !force) return;
  loaded = true;
  const id = visitorId();
  if (!id && !isLoggedIn()) return;
  api.getLikedPosters(id).then((r) => { liked = new Set(r?.ids || []); emit(); }).catch(() => { loaded = false; });
}

// The heart for one piece: { liked, count, toggle }. `piece.likeCount` is what the list API sent.
// Every piece id this visitor / account has hearted (refreshes from the server when the page opens).
export function useLikedIds() {
  useSyncExternalStore(subscribe, () => version);
  useEffect(() => { loadMine(true); }, []);
  return liked;
}

export function usePosterLike(piece) {
  useSyncExternalStore(subscribe, () => version);
  useEffect(loadMine, []);
  const { openLogin } = useOutletContext() || {};
  const id = piece._id;
  const isLiked = liked.has(id);
  const base = counts.has(id) ? counts.get(id) : piece.likeCount || 0;

  async function toggle() {
    // Hearts belong to an account: a visitor who is not logged in gets the login popup instead.
    if (!isLoggedIn() && openLogin) { openLogin(window.location.pathname + window.location.search); return; }
    const vid = visitorId();
    const next = !liked.has(id);
    const before = base;
    // update at once, then settle on what the server says
    next ? liked.add(id) : liked.delete(id);
    counts.set(id, Math.max(0, before + (next ? 1 : -1)));
    emit();
    try {
      const r = await api.setPosterLike(id, vid, next);
      counts.set(id, r.likes);
      r.liked ? liked.add(id) : liked.delete(id);
    } catch {
      next ? liked.delete(id) : liked.add(id); // could not save: put it back
      counts.set(id, before);
    }
    emit();
  }

  return { liked: isLiked, count: base, toggle };
}
