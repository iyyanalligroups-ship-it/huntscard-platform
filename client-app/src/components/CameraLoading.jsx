// Full-screen "camera is getting ready" overlay, so the AR view and Magic Camera never show a bare black screen while their code loads
// (the tracking engine is large), the card's data loads, the tracking data compiles and the camera starts.
// background: a colour for the page-load stage (opaque black), or leave the default to float over the live camera view.
export default function CameraLoading({ text = 'Starting camera…', background = 'rgba(0,0,0,0.35)' }) {
  return (
    <div role="status" aria-live="polite" style={{ position: 'fixed', inset: 0, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 14, background, color: '#fff', zIndex: 12, pointerEvents: 'none' }}>
      <style>{'@keyframes camLoadSpin { to { transform: rotate(360deg); } }'}</style>
      <div style={{ width: 64, height: 64, borderRadius: '50%', border: '4px solid rgba(255,255,255,0.25)', borderTopColor: '#fff', animation: 'camLoadSpin 0.9s linear infinite' }} />
      <div style={{ fontSize: 14, fontWeight: 600, textShadow: '0 1px 4px rgba(0,0,0,0.7)', textAlign: 'center', padding: '0 24px' }}>{text}</div>
    </div>
  );
}
