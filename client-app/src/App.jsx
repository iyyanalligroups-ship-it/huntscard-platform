import { Component, lazy, Suspense, useEffect, useLayoutEffect, useRef } from 'react';
import { Navigate, Route, Routes, useLocation, useNavigationType } from 'react-router-dom';
import { isLoggedIn } from './api.js';
import CameraLoading from './components/CameraLoading.jsx';
import { trackPageView } from './analytics.js';
import ActivityTracker from './components/ActivityTracker.jsx';
import PublicLayout from './components/PublicLayout.jsx';
import Home from './pages/HomeSwitch.jsx'; // renders Home.jsx or HomeD1.jsx per the admin-toggled theme setting
import Shop from './pages/Shop.jsx';
import Catalog from './pages/Catalog.jsx';
import ContactUs from './pages/ContactUs.jsx';
import NotFound from './pages/NotFound.jsx';
import Seo from './components/Seo.jsx';
import LandingPage from './pages/LandingPage.jsx';
import { LANDING_PAGES } from './landingPages.js';
import MagicArt from './pages/MagicArt.jsx';
import MagicPosterDetail from './pages/MagicPosterDetail.jsx';
import MagicPosterCart from './pages/MagicPosterCart.jsx';
import Faq from './pages/Faq.jsx';
import AboutUs from './pages/AboutUs.jsx';
import WhatIsHuntsworld from './pages/WhatIsHuntsworld.jsx';
import ChatSupport from './pages/ChatSupport.jsx';
import PrivacyPolicy from './pages/PrivacyPolicy.jsx';
import TermsConditions from './pages/TermsConditions.jsx';

// Loaded only when the route is visited, so public marketing pages don't download the dashboard,
// profile, login and 3D code. Same components and behaviour, just split into separate files.
const Login = lazy(() => import('./pages/Login.jsx'));
const Register = lazy(() => import('./pages/Register.jsx'));
const ForgotPassword = lazy(() => import('./pages/ForgotPassword.jsx'));
const ResetPassword = lazy(() => import('./pages/ResetPassword.jsx'));
const ChangePassword = lazy(() => import('./pages/ChangePassword.jsx'));
const Impersonate = lazy(() => import('./pages/Impersonate.jsx'));
const LikedPosters = lazy(() => import('./pages/LikedPosters.jsx'));
const Layout = lazy(() => import('./components/Layout.jsx'));
const DashboardHome = lazy(() => import('./pages/DashboardHome.jsx'));
const Dashboard = lazy(() => import('./pages/Dashboard.jsx'));
const Profile = lazy(() => import('./pages/Profile.jsx'));
const ZingConfigure = lazy(() => import('./pages/ZingConfigure.jsx'));
const Track = lazy(() => import('./pages/Track.jsx'));
const Settings = lazy(() => import('./pages/Settings.jsx'));
const PrivacyConsent = lazy(() => import('./pages/PrivacyConsent.jsx'));
const MyActivity = lazy(() => import('./pages/MyActivity.jsx'));
const SupportTickets = lazy(() => import('./pages/SupportTickets.jsx'));
const Notifications = lazy(() => import('./pages/Notifications.jsx'));
const ArLayout = lazy(() => import('./pages/ArLayout.jsx'));
const Contacts = lazy(() => import('./pages/Contacts.jsx'));
const TapHistory = lazy(() => import('./pages/TapHistory.jsx'));
const Appointments = lazy(() => import('./pages/Appointments.jsx'));
const PublicProfile = lazy(() => import('./pages/PublicProfile.jsx'));
const MagicBusinessCard = lazy(() => import('./pages/MagicBusinessCard.jsx'));

// Blank frame while a lazy route loads (HomeSwitch does the same while it loads its setting).
function Lazy({ children }) {
  return <Suspense fallback={null}>{children}</Suspense>;
}

// Lazy-loaded ("Mark 1" experiment) -- pulls in mind-ar/@tensorflow/tfjs,
// a heavy and still-unproven dependency. Loading it eagerly like every
// other page above would put it in the SAME shared bundle everything else
// depends on, so a problem in it could break every route in the app, not
// just this one -- lazy-loading keeps it fully isolated to the moment
// someone actually visits this specific page, matching the "fully
// isolated, delete-able" intent this experiment was built with.
const HuntsEngineTest = lazy(() => import('./pages/HuntsEngineTest.jsx'));

// Same reasoning as HuntsEngineTest above -- Magic Camera pulls in the
// same heavy mind-ar/three.js stack, kept lazy-loaded so it can't affect
// any other route's bundle.
const MagicCamera = lazy(() => import('./pages/MagicCamera.jsx'));
// A SEPARATE page from MagicCamera.jsx above, on purpose -- scans only
// targets with a 3D model set and renders just the model (no video plane
// at all), so this can be built/tuned without touching MagicCamera.jsx's
// own already-working video flow. See MagicCamera3D.jsx's own top comment.
const MagicCamera3D = lazy(() => import('./pages/MagicCamera3D.jsx'));


// Debugging aid for the Mark 1 experiment only -- a crash inside
// HuntsEngineTest (or its mind-ar/tfjs imports) would otherwise unmount
// the whole app with a silent blank page and no way to see why, since
// there's no error boundary anywhere else in this app either. Shows the
// actual error message + stack on screen instead, so it doesn't require
// digging through DevTools (especially awkward when testing over a
// phone). Delete-able along with the rest of Mark 1.
class HuntsEngineTestErrorBoundary extends Component {
  state = { error: null };
  static getDerivedStateFromError(error) {
    return { error };
  }
  render() {
    if (this.state.error) {
      return (
        <div className="error-banner" style={{ whiteSpace: 'pre-wrap' }}>
          HuntsEngine Test crashed:{'\n'}
          {this.state.error.message}
          {'\n\n'}
          {this.state.error.stack}
        </div>
      );
    }
    return this.props.children;
  }
}

// Same "show the crash instead of a blank page" reasoning as
// HuntsEngineTestErrorBoundary above -- own separate boundary, since
// Magic Camera's mind-ar pipeline is the same still-being-tuned pipeline
// that spike validated.
class MagicCameraErrorBoundary extends Component {
  state = { error: null };
  static getDerivedStateFromError(error) {
    return { error };
  }
  render() {
    if (this.state.error) {
      return (
        <div className="error-banner" style={{ whiteSpace: 'pre-wrap' }}>
          Magic Camera crashed:{'\n'}
          {this.state.error.message}
          {'\n\n'}
          {this.state.error.stack}
        </div>
      );
    }
    return this.props.children;
  }
}

// The camera pages are full-screen tools with no visible heading. A screen-reader-only <h1> gives each
// one a title for assistive tech and site audits, without changing how the page looks.
const srOnly = { position: 'absolute', width: 1, height: 1, margin: -1, padding: 0, overflow: 'hidden', clip: 'rect(0 0 0 0)', whiteSpace: 'nowrap', border: 0 };
function CameraShell({ title, children }) {
  return (
    <>
      <h1 style={srOnly}>{title}</h1>
      {children}
    </>
  );
}

// A visitor who is not logged in is sent to the login page, which remembers where they were going
// (state.from) and takes them there after they log in.
function RequireAuth({ children }) {
  const location = useLocation();
  if (!isLoggedIn()) return <Navigate to="/login" replace state={{ from: location.pathname + location.search }} />;
  return children;
}

// Scroll behaviour between pages:
//  - opening a page by a link / navigate() (PUSH or REPLACE) starts it at the top, instead of carrying
//    the previous page's scroll position across;
//  - going Back / Forward (POP) puts the visitor back at the exact spot they left that page, tracked
//    per history entry (location.key). Content that loads late (images, data) is waited for.
// Positions live in memory only, so a full reload still starts at the top.
const savedScroll = new Map();

function ScrollToTop() {
  const location = useLocation();
  const navigationType = useNavigationType();
  const keyRef = useRef(location.key);
  const lastYRef = useRef(0);
  const prevPathRef = useRef(null);

  // Browsers restore scroll on their own (and on reload); handle it ourselves instead.
  useLayoutEffect(() => {
    if ('scrollRestoration' in window.history) window.history.scrollRestoration = 'manual';
    window.scrollTo({ top: 0, left: 0, behavior: 'instant' });
    // Layout can still be growing (images, lazy sections) when the browser applies its own
    // restore, so re-assert the top once the page has loaded.
    const toTop = () => window.scrollTo({ top: 0, left: 0, behavior: 'instant' });
    window.addEventListener('load', toTop);
    const timer = setTimeout(toTop, 150);
    return () => {
      window.removeEventListener('load', toTop);
      clearTimeout(timer);
    };
  }, []);

  // Keep track of where the visitor is on the current history entry.
  useLayoutEffect(() => {
    let frame = 0;
    function onScroll() {
      // The login/register popup pins <body> with position:fixed, which makes scrollY read 0 -- ignore it.
      if (document.body.style.position === 'fixed') return;
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        lastYRef.current = window.scrollY;
        savedScroll.set(keyRef.current, window.scrollY);
      });
    }
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      window.removeEventListener('scroll', onScroll);
      cancelAnimationFrame(frame);
    };
  }, []);

  useLayoutEffect(() => {
    // Remember where we were on the entry we are leaving.
    if (keyRef.current !== location.key && document.body.style.position !== 'fixed') {
      savedScroll.set(keyRef.current, lastYRef.current);
    }
    keyRef.current = location.key;

    const pathChanged = prevPathRef.current !== null && prevPathRef.current !== location.pathname;
    prevPathRef.current = location.pathname;

    if (navigationType === 'POP') {
      // Back / Forward: return to the saved spot, retrying while the page is still growing.
      const target = savedScroll.get(location.key) ?? 0;
      lastYRef.current = target;
      window.scrollTo({ top: target, left: 0, behavior: 'instant' });
      if (target <= 0) return undefined;
      let tries = 0;
      let cancelled = false;
      const cancel = () => { cancelled = true; };
      // A deliberate scroll by the visitor wins over the restore.
      window.addEventListener('wheel', cancel, { passive: true, once: true });
      window.addEventListener('touchstart', cancel, { passive: true, once: true });
      window.addEventListener('keydown', cancel, { once: true });
      const timer = setInterval(() => {
        tries += 1;
        if (cancelled || tries > 25) { clearInterval(timer); return; }
        if (Math.abs(window.scrollY - target) < 2) { if (tries > 3) clearInterval(timer); return; }
        window.scrollTo({ top: target, left: 0, behavior: 'instant' });
      }, 80);
      return () => {
        clearInterval(timer);
        window.removeEventListener('wheel', cancel);
        window.removeEventListener('touchstart', cancel);
        window.removeEventListener('keydown', cancel);
      };
    }

    // New page via link: start at the top. Same page with only a query/hash change (tabs, filters): stay put.
    if (pathChanged) {
      lastYRef.current = 0;
      window.scrollTo({ top: 0, left: 0, behavior: 'instant' });
    }
    return undefined;
  }, [location.key]); // eslint-disable-line react-hooks/exhaustive-deps

  return null;
}

// One GA4 page_view per route change. The timeout lets the page set its title first.
function RouteAnalytics() {
  const { pathname } = useLocation();
  useEffect(() => {
    const t = setTimeout(() => trackPageView(pathname), 0);
    return () => clearTimeout(t);
  }, [pathname]);
  return null;
}

export default function App() {
  return (
    <>
      <ScrollToTop />
      <Seo />
      <RouteAnalytics />
      <ActivityTracker />
      <Routes>
      {/* Public site -- anyone can browse and buy without an account */}
      <Route path="/" element={<PublicLayout />}>
        <Route index element={<Home />} />
        <Route path="shop" element={<Shop />} />
        <Route path="catalog" element={<Catalog />} />
        <Route path="contact" element={<ContactUs />} />
        <Route path="magic-art" element={<MagicArt />} />
        <Route path="magic-art/:id" element={<MagicPosterDetail kind="magic" />} />
        <Route path="street-art/:id" element={<MagicPosterDetail kind="street" />} />
        <Route path="magic-poster-cart" element={<MagicPosterCart />} />
        <Route path="faq" element={<Faq />} />
        <Route path="about" element={<AboutUs />} />
        <Route path="huntsworld" element={<WhatIsHuntsworld />} />
        <Route path="chat" element={<ChatSupport />} />
        <Route path="privacy-policy" element={<PrivacyPolicy />} />
        <Route path="terms-condition" element={<TermsConditions />} />
        {/* Keyword landing pages, one route per entry in landingPages.js */}
        {LANDING_PAGES.map((page) => (
          <Route key={page.path} path={page.path.slice(1)} element={<LandingPage page={page} />} />
        ))}
        {/* Unknown address: real "not found" page (Seo.jsx marks it noindex) */}
        <Route path="*" element={<NotFound />} />
      </Route>

      {/* Public tap page -- what a stranger sees when they tap the physical
          card or scan its QR code. No login, standalone (not wrapped in
          PublicLayout's marketing-site header). */}
      <Route path="/c/:clientId" element={<Lazy><PublicProfile /></Lazy>} />

      {/* Magic Camera -- moved here from /dashboard/magic-camera so it's
          reachable with NO login at all (its data, GET /api/public/magic-art,
          was already unauthenticated -- only this route was gated). Standalone
          like /c/:clientId above, not wrapped in PublicLayout's marketing
          header, since this is a full camera/AR experience. Logged-in users
          reach the SAME url from the dashboard nav (see Layout.jsx). */}
      <Route
        path="/magic-camera"
        element={
          <CameraShell title="Magic Camera">
            <MagicCameraErrorBoundary>
            <Suspense fallback={<CameraLoading text="Starting camera…" background="#000" />}>
              <MagicCamera />
            </Suspense>
          </MagicCameraErrorBoundary>
          </CameraShell>
        }
      />
      {/* Same page, scoped to one client -- reached from that client's own
          AR QR via the "choose AR or Magic" screen in PublicProfile.jsx.
          MagicCamera.jsx reads :clientId itself (useParams) to compile/
          track just their one Magic Business Card instead of the full
          gallery the bare /magic-camera route above still scans. */}
      <Route
        path="/magic-camera/:clientId"
        element={
          <CameraShell title="Magic Camera">
            <MagicCameraErrorBoundary>
            <Suspense fallback={<CameraLoading text="Starting camera…" background="#000" />}>
              <MagicCamera />
            </Suspense>
          </MagicCameraErrorBoundary>
          </CameraShell>
        }
      />
      {/* Separate 3D-model-only camera -- same "reachable with no login"
          and "same url reached from the dashboard" reasoning as
          /magic-camera above, kept on its own route/page entirely so it
          can't affect that one's already-working video flow. See
          MagicCamera3D.jsx's own top comment. */}
      <Route
        path="/magic-camera-3d"
        element={
          <CameraShell title="Magic Camera 3D">
            <MagicCameraErrorBoundary>
            <Suspense fallback={<CameraLoading text="Starting camera…" background="#000" />}>
              <MagicCamera3D />
            </Suspense>
          </MagicCameraErrorBoundary>
          </CameraShell>
        }
      />
      <Route
        path="/magic-camera-3d/:clientId"
        element={
          <CameraShell title="Magic Camera 3D">
            <MagicCameraErrorBoundary>
            <Suspense fallback={<CameraLoading text="Starting camera…" background="#000" />}>
              <MagicCamera3D />
            </Suspense>
          </MagicCameraErrorBoundary>
          </CameraShell>
        }
      />

      <Route path="/login" element={<Lazy><Login /></Lazy>} />
      <Route path="/impersonate" element={<Lazy><Impersonate /></Lazy>} />
      <Route path="/register" element={<Lazy><Register /></Lazy>} />
      <Route path="/forgot-password" element={<Lazy><ForgotPassword /></Lazy>} />
      <Route path="/reset-password" element={<Lazy><ResetPassword /></Lazy>} />
      <Route
        path="/change-password"
        element={
          <RequireAuth>
            <Lazy><ChangePassword /></Lazy>
          </RequireAuth>
        }
      />

      {/* Authenticated area -- unchanged from before, just now reached
          via Login rather than being the whole app */}
      <Route
        path="/dashboard"
        element={
          <RequireAuth>
            <Lazy><Layout /></Lazy>
          </RequireAuth>
        }
      >
        <Route index element={<Lazy><DashboardHome /></Lazy>} />
        <Route
          path="huntsengine-test"
          element={
            <HuntsEngineTestErrorBoundary>
              <Suspense fallback={<p className="subtitle">Loading…</p>}>
                <HuntsEngineTest />
              </Suspense>
            </HuntsEngineTestErrorBoundary>
          }
        />
        <Route path="magic-business-card" element={<Lazy><MagicBusinessCard /></Lazy>} />
        <Route path="tap-history" element={<Lazy><TapHistory /></Lazy>} />
        <Route path="appointments" element={<Lazy><Appointments /></Lazy>} />
        <Route path="profile" element={<Lazy><Dashboard /></Lazy>} />
        <Route path="settings" element={<Lazy><Profile /></Lazy>} />
        <Route path="zing" element={<Lazy><ZingConfigure /></Lazy>} />
        <Route path="ar-layout" element={<Lazy><ArLayout /></Lazy>} />
        <Route path="upgrade" element={<Shop />} />
        <Route path="track" element={<Lazy><Track /></Lazy>} />
        <Route path="liked" element={<Lazy><LikedPosters /></Lazy>} />
        <Route path="magic-poster-orders" element={<Navigate to="/dashboard/upgrade?history=poster" replace />} />
        <Route path="account-settings" element={<Lazy><Settings /></Lazy>} />
        <Route path="privacy" element={<Lazy><PrivacyConsent /></Lazy>} />
        <Route path="activity" element={<Lazy><MyActivity /></Lazy>} />
        <Route path="tickets" element={<Lazy><SupportTickets /></Lazy>} />
        <Route path="notifications" element={<Lazy><Notifications /></Lazy>} />
        <Route path="contacts" element={<Lazy><Contacts /></Lazy>} />
      </Route>

      </Routes>
    </>
  );
}
