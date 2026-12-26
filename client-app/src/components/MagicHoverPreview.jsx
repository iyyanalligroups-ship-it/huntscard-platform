import { useRef, useState } from 'react';

const PORTRAIT_ASPECT = 1080 / 1350; // matches admin's own fallback -- see MagicArt.jsx's PORTRAIT_SIZE

// Hover the image to preview every overlay video positioned EXACTLY as it
// will be when someone actually scans it with Magic Camera -- same math
// as admin-app's own live-preview reference (MagicArt.jsx's ScanPreview),
// kept as a separate copy since client-app and admin-app are separate
// apps/packages, not because the logic differs. A piece can have MORE
// THAN ONE overlay clip, each with its own box on the base image (x/y/
// width/height, percentages of the image's own size) -- NOT just one
// video stretched across the whole thing, so every overlay renders as
// its own positioned box, same as the real WebGL version.
//
// The container is locked to the image's real aspect ratio (imageWidth/
// imageHeight) with the image itself `object-fit: cover` -- without this,
// a plain `width:100%, height:auto` <img> can drift out of sync with the
// overlay boxes' own percentages if the rendered size doesn't exactly
// track the stored dimensions (e.g. before the image has loaded).
//
// Per-overlay crop math: `videoCrop` is a fractional (0-1) rectangle of
// the VIDEO's own natural size that gets stretched to fill its box in
// production. Scale the video up so the crop rectangle's width/height
// each become 100% of its box (scale factor 1/crop.width, 1/crop.height),
// then shift it left/up by crop.x/crop.width and crop.y/crop.height (as
// percentages) so that corner of the crop lands on the box's own
// top-left corner. `objectFit: 'fill'` matches the WebGL version's
// non-uniform stretch.
// withSound: play the clip's own audio on hover. Browsers only allow sound after the person has clicked or
// tapped somewhere on the page once; until then the clip falls back to playing silently instead of failing.
export default function MagicHoverPreview({ imageUrl, overlays, imageWidth, imageHeight, alt, onClick, className, style, withSound = false, tapToPreview = false }) {
  // Two ways to start the preview: a mouse hovering (hovering) and, with tapToPreview, a tap or click (tapped).
  const [hovering, setHovering] = useState(false);
  const [tapped, setTapped] = useState(false);
  const [soundBlocked, setSoundBlocked] = useState(false); // the browser refused sound until the page gets a click
  const videoRefs = useRef({});
  const list = (overlays || []).filter((o) => o.videoUrl);
  const active = hovering || tapped;
  const showVideo = active && list.length > 0;
  const aspect = imageWidth && imageHeight ? imageWidth / imageHeight : PORTRAIT_ASPECT;

  // A touch screen has no hover: the browser fakes mouseenter/focus on a tap and never sends the matching leave, so
  // those events are ignored there and only the tap counts.
  const isTouch = () => tapToPreview && typeof window !== 'undefined' && window.matchMedia('(hover: none)').matches;

  function playAll() {
    Object.values(videoRefs.current).forEach((v) => {
      if (!v) return;
      v.muted = !withSound;
      v.play().then(() => { if (withSound) setSoundBlocked(false); }).catch(() => {
        // Sound was blocked by the browser (no click on the page yet) -- play muted rather than not at all.
        if (withSound) setSoundBlocked(true);
        v.muted = true;
        v.play().catch(() => {});
      });
    });
  }
  function stopAll() {
    Object.values(videoRefs.current).forEach((v) => {
      if (!v) return;
      v.pause();
      v.currentTime = 0;
    });
  }

  function handleEnter() {
    if (isTouch()) return;
    setHovering(true);
    playAll();
  }
  function handleLeave() {
    if (isTouch()) return;
    setHovering(false);
    if (!tapped) stopAll();
  }
  // With tapToPreview a click (or tap) pins the preview on, and the next one turns it off -- this is what makes it
  // work on a phone, and also in a narrow desktop window where "hover" is not obvious.
  function handleClick(e) {
    if (tapToPreview) {
      if (tapped) {
        setTapped(false);
        if (!hovering || isTouch()) stopAll();
      } else {
        setTapped(true);
        playAll();
      }
    }
    if (onClick) onClick(e);
  }

  return (
    <button
      type="button"
      className={className}
      style={{
        position: 'relative',
        overflow: 'hidden',
        width: '100%',
        aspectRatio: String(aspect),
        background: 'none',
        border: 'none',
        padding: 0,
        ...style,
      }}
      onMouseEnter={handleEnter}
      onMouseLeave={handleLeave}
      onFocus={tapToPreview ? undefined : handleEnter}
      onBlur={tapToPreview ? undefined : handleLeave}
      onClick={handleClick}
    >
      <img
        src={imageUrl}
        alt={alt}
        style={{
          position: 'absolute',
          inset: 0,
          width: '100%',
          height: '100%',
          objectFit: 'cover',
          opacity: showVideo ? 0 : 1,
          transition: 'opacity 150ms',
        }}
      />
      {list.map((overlay) => {
        const crop = overlay.videoCrop || { x: 0, y: 0, width: 1, height: 1 };
        return (
          <div
            key={overlay.videoUrl}
            style={{
              position: 'absolute',
              left: `${overlay.x}%`,
              top: `${overlay.y}%`,
              width: `${overlay.width}%`,
              height: `${overlay.height}%`,
              overflow: 'hidden',
              pointerEvents: 'none',
            }}
          >
            <video
              // Keyed to the URL itself -- a plain `src` prop change updates
              // the DOM attribute, but an already-loaded <video> element
              // doesn't reliably reload just because that attribute changed
              // (needs an explicit .load()). Keying it forces React to mount
              // a genuinely fresh element whenever the video is replaced, so
              // the old buffered content can't keep playing on hover.
              key={overlay.videoUrl}
              ref={(el) => (videoRefs.current[overlay.videoUrl] = el)}
              src={overlay.videoUrl}
              muted={!withSound}
              loop
              playsInline
              style={{
                position: 'absolute',
                width: `${100 / crop.width}%`,
                height: `${100 / crop.height}%`,
                left: `${-(crop.x / crop.width) * 100}%`,
                top: `${-(crop.y / crop.height) * 100}%`,
                objectFit: 'fill',
                opacity: showVideo ? 1 : 0,
                transition: 'opacity 150ms',
              }}
            />
          </div>
        );
      })}
      {withSound && soundBlocked && active && (
        <span style={{ position: 'absolute', bottom: 8, right: 8, fontSize: 11, fontWeight: 700, color: '#fff', background: 'rgba(0,0,0,0.65)', padding: '3px 9px', borderRadius: 999 }}>
          Click the picture for sound
        </span>
      )}
      {list.length > 0 && (tapToPreview ? true : !hovering) && (
        <span
          style={{
            position: 'absolute',
            bottom: 8,
            left: 8,
            fontSize: 11,
            fontWeight: 700,
            color: '#fff',
            background: 'rgba(0,0,0,0.55)',
            padding: '3px 9px',
            borderRadius: 999,
          }}
        >
          {tapToPreview ? (tapped ? 'Tap to stop' : 'Tap to preview') : 'Hover to preview'}
        </span>
      )}
    </button>
  );
}
