import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { Link, useParams } from 'react-router-dom';
import { ArrowLeft, ArrowRight, Camera, Check, ChevronDown, Heart, House, MapPin, Maximize2, Minus, Package, Plane, Plus, ShoppingCart, Sparkles, X } from 'lucide-react';
import { api, API_URL } from '../api.js';
import { useCart } from '../cart.jsx';
import MagicHoverPreview from '../components/MagicHoverPreview.jsx';
import { usePosterLike } from '../posterLikes.js';
import { A4, cardBadges, isA4Shape, isSet, packBadge, packRows, pieceName, posterOrientation, totalPieces } from '../magicPoster.js';
import { DELIVERY_STRIP, SCAN_STEPS, SET_STEPS, SINGLE_STEPS, STICK_NOTE, resolvePageText } from '../magicPosterCopy.js';
import '../magic-detail.css';

// Fixed target rendered by the backend: a QR for /magic-camera.
const MAGIC_CAMERA_QR_URL = `${API_URL}/api/public/qr/magic-camera`;

// English line first, Hindi line under it.
function Bilingual({ text, as: Tag = 'p' }) {
  return (
    <>
      {text.en && <Tag>{text.en}</Tag>}
      {text.hi && <Tag className="md-hi" lang="hi">{text.hi}</Tag>}
    </>
  );
}

function Accordion({ title, children, defaultOpen = false }) {
  return (
    <details className="md-acc" open={defaultOpen}>
      <summary>
        <span>{title}</span>
        <ChevronDown size={18} aria-hidden="true" />
      </summary>
      <div className="md-acc-body">{children}</div>
    </details>
  );
}

// One poster's page, for both Magic Art (/magic-art/:id) and Street Art
// (/street-art/:id) -- the two share the same fields, only the list they
// are read from, the back link and the "where" line differ.
export default function MagicPosterDetail({ kind = 'magic' }) {
  const { id } = useParams();
  const cart = useCart();
  const isStreet = kind === 'street';
  const [piece, setPiece] = useState(undefined); // undefined = loading, null = not found
  const [error, setError] = useState('');
  const [qty, setQty] = useState(1);
  const [added, setAdded] = useState(false);
  const [showPoster, setShowPoster] = useState(false); // the poster picture alone, full screen, for scanning from this screen
  // Admin-editable page text: shared text here, and each poster's own text is laid over it below.
  const [sharedText, setSharedText] = useState(null);
  useEffect(() => {
    api.getMagicPosterPage().then((res) => setSharedText(res?.content || null)).catch(() => {}); // keep the built-in text
  }, []);

  useEffect(() => {
    let live = true;
    setPiece(undefined);
    setError('');
    const load = isStreet ? api.getPublicStreetArtShop() : api.getPublicMagicArt();
    load
      .then((list) => {
        if (!live) return;
        const found = (Array.isArray(list) ? list : []).find((p) => p._id === id && p.active);
        setPiece(found ? { ...found, kind } : null);
      })
      .catch((err) => {
        if (!live) return;
        setError(err.message);
        setPiece(null);
      });
    return () => {
      live = false;
    };
  }, [id, kind, isStreet]);

  // Counts one page open for the automatic badges (the server ignores repeats from the same visitor).
  const pieceId = piece?._id;
  useEffect(() => {
    if (pieceId) api.trackPosterEvent(pieceId, 'view');
  }, [pieceId]);

  useEffect(() => {
    if (piece) document.title = `${pieceName(piece, isStreet ? 'Street Art' : 'Magic Poster')} | HuntsTAG`;
  }, [piece, isStreet]);

  useEffect(() => {
    window.scrollTo(0, 0);
    setShowPoster(false);
  }, [id]);

  // Escape closes the poster popup.
  useEffect(() => {
    if (!showPoster) return undefined;
    const onKey = (e) => e.key === 'Escape' && setShowPoster(false);
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [showPoster]);

  const backTo = '/magic-art';
  const backLabel = isStreet ? 'All Street Art' : 'All Magic Posters';

  if (piece === undefined) {
    return <div className="md-page"><p className="subtitle">Loading…</p></div>;
  }
  if (!piece) {
    return (
      <div className="md-page">
        <Link to={backTo} className="md-back"><ArrowLeft size={16} /> Back to Magic Posters</Link>
        {error && <div className="error-banner">{error}</div>}
        <div className="card" style={{ textAlign: 'center' }}>
          <p className="subtitle" style={{ margin: 0 }}>We couldn't find this poster. It may have been removed.</p>
        </div>
      </div>
    );
  }

  // This poster's own text wins, then the shared text, then the built-in text.
  const pageText = resolvePageText({ ...(sharedText || {}), ...(piece.pageText || {}) });
  const name = pieceName(piece, isStreet ? 'Street Art' : 'Magic Poster');
  const set = isSet(piece);
  const rows = packRows(piece);
  const pieces = totalPieces(piece);
  const orientation = posterOrientation(piece);
  const buyable = Boolean(piece.chargeAmount);
  const onSale = piece.discountPriceAmount > 0 && piece.priceAmount > piece.discountPriceAmount;

  function addToCart() {
    cart.addItem(piece, qty);
    api.trackPosterEvent(piece._id, 'cart');
    setAdded(true);
    setTimeout(() => setAdded(false), 1800);
  }

  return (
    <div className="md-page">
      <Link to={backTo} className="md-back"><ArrowLeft size={16} /> {backLabel}</Link>

      {/* ── Top: picture + buy box ─────────────────────────────── */}
      <section className="md-top">
        <div className="md-media">
          <MagicHoverPreview
            className="md-media-trigger"
            imageUrl={piece.imageUrl}
            overlays={piece.overlays}
            imageWidth={piece.imageWidth}
            imageHeight={piece.imageHeight}
            alt={name}
            tapToPreview
            withSound
          />
          <span className="md-media-hint mp-ico"><Sparkles size={13} /> Hover or tap the picture to preview the video</span>
        </div>

        <div className="md-buy">
          <div className="md-pills">
            {cardBadges(piece).map((b) => <span key={b.key} className={`ss-badge tone-${b.tone}`}>{b.text}</span>)}
            {!isStreet && <span className="md-pill is-strong">{packBadge(piece)}</span>}
            {set && pieces > 0 && <span className="md-pill">{pieces} pieces</span>}
            {set && piece.coverage && <span className="md-pill">Covers {piece.coverage}</span>}
            {!set && isA4Shape(piece) && <span className="md-pill">A4 · {A4[orientation]}</span>}
            <span className="md-pill">Plays video with Magic Camera</span>
          </div>

          <div className="md-title-row">
            <h1 className="md-title">{name}</h1>
            <LikeButton piece={piece} name={name} />
          </div>
          {isStreet && piece.location && <p className="md-location">{piece.location}</p>}

          {isStreet ? (
            piece.mapUrl ? (
              <div className="md-actions">
                <a href={piece.mapUrl} target="_blank" rel="noopener noreferrer" className="md-add mp-ico"><MapPin size={16} /> View on map</a>
              </div>
            ) : null
          ) : buyable ? (
            <>
              <p className="md-price">
                <b>₹{piece.chargeAmount}</b>
                {onSale && <s>₹{piece.priceAmount}</s>}
              </p>
              <div className="md-price-note"><Bilingual text={pageText.deliveryNote} /></div>
              <div className="md-actions">
                <div className="md-qty-row">
                  <span>{pageText.quantityLabel.en}{pageText.quantityLabel.hi && <small className="md-hi" lang="hi"> · {pageText.quantityLabel.hi}</small>}</span>
                  <div className="md-qty" role="group" aria-label="Quantity">
                    <button type="button" onClick={() => setQty((q) => Math.max(1, q - 1))} aria-label="Decrease quantity"><Minus size={15} /></button>
                    <span>{qty}</span>
                    <button type="button" onClick={() => setQty((q) => Math.min(20, q + 1))} aria-label="Increase quantity"><Plus size={15} /></button>
                  </div>
                </div>
                <button type="button" className="md-add mp-ico" onClick={addToCart}>
                  {added ? <><Check size={16} /> Added to cart</> : <><ShoppingCart size={16} /> Add to cart</>}
                </button>
              </div>
              {cart.totalCount > 0 && (
                <Link to="/magic-poster-cart" className="md-cart-link mp-ico">
                  View cart ({cart.totalCount}) · ₹{cart.totalAmount} <ArrowRight size={14} />
                </Link>
              )}
            </>
          ) : (
            <p className="md-price-note">This poster is not available to buy right now.</p>
          )}

          {!isStreet && (
          <div className="md-delivery" aria-label="Delivery">
            <div className="md-delivery-track">
              <div className="md-delivery-node"><Package size={30} strokeWidth={1.6} /><b>{DELIVERY_STRIP.from.en}</b><small className="md-hi" lang="hi">{DELIVERY_STRIP.from.hi}</small></div>
              <div className="md-delivery-line" aria-hidden="true"><Plane size={22} /></div>
              <div className="md-delivery-node"><House size={30} strokeWidth={1.6} /><b>{DELIVERY_STRIP.to.en}</b><small className="md-hi" lang="hi">{DELIVERY_STRIP.to.hi}</small></div>
            </div>
            <p>{DELIVERY_STRIP.note.en}</p>
            <p className="md-hi" lang="hi">{DELIVERY_STRIP.note.hi}</p>
          </div>
          )}

          <div className="md-details">
            <Accordion title="Product description" defaultOpen>
              {piece.description ? <p>{piece.description}</p> : <Bilingual text={set ? pageText.descriptionSet : pageText.descriptionSingle} />}
              <ul className="md-list">
                {!isStreet && <li>Type: {set ? `Set of ${pieces} pieces` : 'Single poster'}</li>}
                {set && piece.coverage && <li>Covers about {piece.coverage} when hung</li>}
                {pageText.bullets.map((b) => (
                  <li key={b.en || b.hi}>{b.en}{b.hi && <small className="md-hi" lang="hi" style={{ display: 'block' }}>{b.hi}</small>}</li>
                ))}
              </ul>
              <div className="md-fine"><Bilingual text={pageText.colourNote} /></div>
            </Accordion>
            {!isStreet && <Accordion title="Packaging"><Bilingual text={pageText.packaging} /></Accordion>}
            {!isStreet && <Accordion title="Shipping & delivery"><Bilingual text={pageText.shipping} /></Accordion>}
          </div>
        </div>
      </section>

      {/* ── Scan it (replaces the old popup) ───────────────────── */}
      <section className="md-section md-scan" aria-labelledby="md-scan-h">
        <div className="md-scan-copy">
          <span className="md-eyebrow mp-ico"><Camera size={14} /> Magic Camera</span>
          <h2 id="md-scan-h">See it come alive</h2>
          <p className="md-lead">Scan this poster with your phone camera and a video plays on it. You can try it right now from this screen.</p>
          <p className="md-lead md-hi" lang="hi">Apne phone ke camera se is poster ko scan kijiye aur us par video chalega. Aap abhi isi screen se try kar sakte hain.</p>
          <ol className="md-steps">
            {SCAN_STEPS.map((step, i) => (
              <li key={step.en}>
                <span className="md-step-no">{i + 1}</span>
                <div><Bilingual text={step} /></div>
              </li>
            ))}
          </ol>
          <div className="md-scan-buttons">
            <Link to="/magic-camera" className="md-open-camera mp-ico">
              Open Magic Camera <ArrowRight size={15} />
            </Link>
            <button type="button" className="md-show-poster mp-ico" onClick={() => setShowPoster(true)}>
              <Maximize2 size={15} /> Show poster to scan
            </button>
          </div>
          <p className="md-scan-tip">
            On a computer: scan the QR with your phone, then press “Show poster to scan” and point the phone camera at the picture.
          </p>
          <p className="md-scan-tip md-hi" lang="hi">
            Computer par: phone se QR scan kijiye, phir “Show poster to scan” dabaiye aur phone ka camera tasveer par point kijiye.
          </p>
        </div>
        <div className="md-scan-qr">
          <img src={MAGIC_CAMERA_QR_URL} alt="QR code to open Magic Camera" width="168" height="168" />
          <p>On a computer? Scan this QR with your phone to open Magic Camera.</p>
          <p className="md-hi" lang="hi">Computer par hain? Phone se ye QR scan karke Magic Camera kholiye.</p>
        </div>
      </section>

      {showPoster &&
        createPortal(
          <div className="md-poster-backdrop" onClick={(e) => e.target === e.currentTarget && setShowPoster(false)} role="dialog" aria-modal="true" aria-label={`${name} - scan with Magic Camera`}>
            <div className="md-poster-box" style={{ '--md-aspect': piece.imageWidth && piece.imageHeight ? piece.imageWidth / piece.imageHeight : 4 / 5 }}>
              <button type="button" className="md-poster-close" onClick={() => setShowPoster(false)} aria-label="Close">
                <X size={18} />
              </button>
              <img className="md-poster-img" src={piece.imageUrl} alt={name} />
            </div>
          </div>,
          document.body
        )}

      {/* ── What is in the pack ────────────────────────────────── */}
      <section className="md-section" aria-labelledby="md-pack-h">
        <h2 id="md-pack-h">What is in the pack</h2>
        <div className="md-pack">
          {rows.map((row, i) => (
            <div className="md-pack-row" key={`${row.label}-${i}`}>
              <span className="md-pack-ico" aria-hidden="true">
                {Array.from({ length: Math.min(Math.max(row.pieces || 1, 1), 6) }, (_, n) => <i key={n} />)}
              </span>
              <div className="md-pack-name">
                <b>{row.label}</b>
                {row.size && <small>{row.size}</small>}
              </div>
              <span className="md-pack-qty">×{row.quantity || 1}</span>
            </div>
          ))}
          <div className="md-pack-row is-total">
            <b className="md-pack-total-label">Total pieces</b>
            <span className="md-pack-qty">{pieces}</span>
          </div>
        </div>
      </section>

      {/* ── Putting it up ──────────────────────────────────────── */}
      <section className="md-section" aria-labelledby="md-up-h">
        <h2 id="md-up-h">Putting it up</h2>
        <ol className="md-steps">
          {(set ? SET_STEPS : SINGLE_STEPS).map((step, i) => (
            <li key={step.en}>
              <span className="md-step-no">{i + 1}</span>
              <div><Bilingual text={step} /></div>
            </li>
          ))}
        </ol>
        <div className="md-note" role="note">
          <b>Not self-adhesive.</b>
          <Bilingual text={STICK_NOTE} />
        </div>
      </section>

      {/* ── FAQ ────────────────────────────────────────────────── */}
      {pageText.faqs.length > 0 && (
        <section className="md-section" aria-labelledby="md-faq-h">
          <h2 id="md-faq-h">Common questions</h2>
          {pageText.faqs.map((item, i) => (
            <Accordion key={`${i}-${item.q.en || item.q.hi}`} title={<>{item.q.en || item.q.hi}{item.q.en && item.q.hi && <small className="md-hi" lang="hi">{item.q.hi}</small>}</>}>
              <Bilingual text={item.a} />
            </Accordion>
          ))}
        </section>
      )}
    </div>
  );
}

// Heart under the poster's title: one like per visitor, the count is everybody's.
function LikeButton({ piece, name }) {
  const like = usePosterLike(piece);
  return (
    <button
      type="button"
      className={`md-like${like.liked ? ' is-on' : ''}`}
      aria-pressed={like.liked}
      aria-label={like.liked ? `Remove like from ${name}` : `Like ${name}`}
      onClick={like.toggle}
    >
      <Heart size={18} fill={like.liked ? 'currentColor' : 'none'} />
      <span>{like.count > 0 ? like.count : 'Like'}</span>
    </button>
  );
}
