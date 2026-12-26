import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Check, Heart, MapPin, ShoppingCart } from 'lucide-react';
import { api } from '../api.js';
import { useCart } from '../cart.jsx';
import { usePosterLike } from '../posterLikes.js';
import { cardBadges, packBadge, pieceName } from '../magicPoster.js';

// Public display of the admin's Magic Art packs (backend/models/MagicArt.js)
// and, below them, the Street Art pieces that are for sale (StreetArt.js).
// A visitor prints or shows a piece on a screen and points the Magic Camera
// page at it (App.jsx/MagicCamera.jsx, no login needed there either).
// Both lists use the same tile (PosterShopCard): square picture, centred
// title, price and a one-tap Add to cart. Clicking the picture or title opens
// that piece's own page (MagicPosterDetail.jsx) with the video preview, what
// is in the pack, how to scan it and the buy button.

function PosterShopCard({ piece, kind, basePath, fallbackName }) {
  const cart = useCart();
  const [added, setAdded] = useState(false);
  const to = `${basePath}/${piece._id}`;
  const name = pieceName(piece, fallbackName);
  const onSale = piece.discountPriceAmount > 0 && piece.priceAmount > piece.discountPriceAmount;
  const buyable = Boolean(piece.chargeAmount);
  const badges = cardBadges(piece);
  const like = usePosterLike(piece);

  function add() {
    cart.addItem({ ...piece, kind }, 1);
    api.trackPosterEvent(piece._id, 'cart');
    setAdded(true);
    setTimeout(() => setAdded(false), 1500);
  }

  return (
    <article className="ss-card">
      <div className="ss-media-wrap">
      {kind === 'street' ? (
        <div className="ss-media"><img src={piece.imageUrl} alt={name} loading="lazy" /></div>
      ) : (
      <Link to={to} className="ss-media" aria-label={`${name} - view details`}>
        <img src={piece.imageUrl} alt={name} loading="lazy" />
      </Link>
      )}
        {kind !== 'street' && <button
          type="button"
          className={`ss-like${like.liked ? ' is-on' : ''}`}
          aria-pressed={like.liked}
          aria-label={like.liked ? `Remove like from ${name}` : `Like ${name}`}
          onClick={like.toggle}
        >
          <Heart size={16} fill={like.liked ? 'currentColor' : 'none'} />
          {like.count > 0 && <span>{like.count}</span>}
        </button>}
      </div>
      {badges.length > 0 && (
        <div className="ss-badges">
          {badges.map((b) => <span key={b.key} className={`ss-badge tone-${b.tone}`}>{b.text}</span>)}
        </div>
      )}
      <h3 className="ss-title">{kind === 'street' ? name : <Link to={to}>{name}</Link>}</h3>
      {kind === 'street' ? (
        <>
          {piece.location ? <p className="ss-sub">{piece.location}</p> : null}
          {piece.mapUrl ? (
            <a href={piece.mapUrl} target="_blank" rel="noopener noreferrer" className="ss-add ss-view mp-ico"><MapPin size={15} /> View on map</a>
          ) : null}
        </>
      ) : (
      <>
      <p className="ss-sub">{packBadge(piece)}{piece.location ? ` · ${piece.location}` : ''}</p>
      {buyable ? (
        <>
          <p className="ss-price">
            {onSale && <s>₹{piece.priceAmount}</s>}
            <b>₹{piece.chargeAmount}</b>
          </p>
          <button type="button" className="ss-add mp-ico" onClick={add}>
            {added ? <><Check size={15} /> Added</> : <>Add to cart · ₹{piece.chargeAmount}</>}
          </button>
        </>
      ) : (
        <Link to={to} className="ss-add ss-view mp-ico">View details</Link>
      )}
      </>
      )}
    </article>
  );
}

export function PosterGrid({ pieces, kind, basePath, fallbackName }) {
  return (
    <div className="ss-grid">
      {pieces.map((piece, i) => (
        <PosterShopCard key={piece._id} piece={piece} kind={kind} basePath={basePath} fallbackName={`${fallbackName} ${i + 1}`} />
      ))}
    </div>
  );
}

export default function MagicArt({ embedded = false }) {
  const cart = useCart();
  const [pieces, setPieces] = useState(null);
  const [streetPieces, setStreetPieces] = useState(null); // null while loading, then a list (may be empty)
  const [error, setError] = useState('');

  useEffect(() => {
    api
      .getPublicMagicArt()
      .then((list) => setPieces((Array.isArray(list) ? list : []).filter((p) => p.active))) // only artworks the admin has activated
      .catch((err) => setError(err.message));
    // Street Art is optional: if it cannot load, the Magic Posters still show.
    api
      .getPublicStreetArtShop()
      .then((list) => setStreetPieces(Array.isArray(list) ? list.filter((p) => p.active) : []))
      .catch(() => setStreetPieces([]));
  }, []);

  return (
    <div>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12, flexWrap: 'wrap' }}>
        <div>
          {!embedded && <h1 className="section-heading" style={{ marginTop: 0 }}>Magic Poster</h1>}
          <p className="section-subheading">
            Open Magic Camera -- no login needed -- and point it at one of the images below to see it come alive.
          </p>
        </div>
        {cart.totalCount > 0 && (
          <Link to="/magic-poster-cart" className="pill-outline mp-ico" style={{ whiteSpace: 'nowrap' }}>
            <ShoppingCart size={16} /> Cart ({cart.totalCount}) · ₹{cart.totalAmount}
          </Link>
        )}
      </div>

      {error && <div className="error-banner">{error}</div>}

      {!pieces ? (
        <p className="subtitle">Loading…</p>
      ) : pieces.length === 0 ? (
        <div className="card" style={{ textAlign: 'center' }}>
          <p className="subtitle" style={{ margin: 0 }}>Nothing here yet — check back soon.</p>
        </div>
      ) : (
        <PosterGrid pieces={pieces} kind="magic" basePath="/magic-art" fallbackName="Art" />
      )}

      <section className="ss-section" style={{ marginTop: 56 }} aria-labelledby="street-art-heading">
        <h2 id="street-art-heading" className="section-heading" style={{ marginTop: 0 }}>Street Art</h2>
        <p className="section-subheading">
          Wall art that comes alive the same way. Find it on the map, scan it with Magic Camera and the video plays on the artwork.
        </p>
        {streetPieces === null ? (
          <p className="subtitle">Loading…</p>
        ) : streetPieces.length === 0 ? (
          <div className="card" style={{ textAlign: 'center' }}>
            <p className="subtitle" style={{ margin: 0 }}>Street Art is coming soon — check back shortly.</p>
          </div>
        ) : (
          <PosterGrid pieces={streetPieces} kind="street" basePath="/street-art" fallbackName="Street Art" />
        )}
      </section>
    </div>
  );
}
