import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Heart } from 'lucide-react';
import { api } from '../api.js';
import { useLikedIds } from '../posterLikes.js';
import { PosterGrid } from './MagicArt.jsx';
import '../magic-detail.css';

// Dashboard > Liked Posters: every Magic Poster and Street Art piece this account has hearted. The hearts live on the
// poster cards; un-hearting one here removes it from this list straight away.
export default function LikedPosters() {
  const likedIds = useLikedIds();
  const [magic, setMagic] = useState(null);
  const [street, setStreet] = useState(null);
  const [error, setError] = useState('');

  useEffect(() => {
    api.getPublicMagicArt().then((l) => setMagic(Array.isArray(l) ? l.filter((p) => p.active) : [])).catch((e) => setError(e.message));
    api.getPublicStreetArtShop().then((l) => setStreet(Array.isArray(l) ? l.filter((p) => p.active) : [])).catch(() => setStreet([]));
  }, []);

  const loading = magic === null || street === null;
  const likedMagic = (magic || []).filter((p) => likedIds.has(String(p._id)));
  const likedStreet = (street || []).filter((p) => likedIds.has(String(p._id)));
  const empty = !loading && likedMagic.length + likedStreet.length === 0;

  return (
    <div>
      <h1 className="page-title" style={{ marginTop: 0 }}>Liked posters</h1>
      <p className="subtitle">The Magic Posters and Street Art you have hearted. Tap a heart to remove it from this list.</p>
      {error && <div className="error-banner">{error}</div>}
      {loading && !error && <p className="subtitle">Loading…</p>}

      {empty && (
        <div className="card" style={{ textAlign: 'center', display: 'grid', gap: 10, justifyItems: 'center' }}>
          <Heart size={28} aria-hidden="true" />
          <p className="subtitle" style={{ margin: 0 }}>You haven't liked any poster yet.</p>
          <Link to="/magic-art" className="pill-outline" style={{ width: 'auto' }}>Browse Magic Posters</Link>
        </div>
      )}

      {likedMagic.length > 0 && (
        <section style={{ marginTop: 18 }}>
          <h2 className="section-heading" style={{ fontSize: 20, marginTop: 0 }}>Magic Posters</h2>
          <PosterGrid pieces={likedMagic} kind="magic" basePath="/magic-art" fallbackName="Art" />
        </section>
      )}
      {likedStreet.length > 0 && (
        <section style={{ marginTop: 28 }}>
          <h2 className="section-heading" style={{ fontSize: 20, marginTop: 0 }}>Street Art</h2>
          <PosterGrid pieces={likedStreet} kind="street" basePath="/street-art" fallbackName="Street Art" />
        </section>
      )}
    </div>
  );
}
