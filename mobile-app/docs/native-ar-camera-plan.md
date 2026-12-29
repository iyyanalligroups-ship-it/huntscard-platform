# Native AR camera and Magic Camera (React Native / Android)

Decision (user, repeated several times): the app's cameras are NOT website pages in a WebView. The app has its own code base. It shares only
the backend API with the website. Nothing here may load `huntstag.com` pages or reuse website JS.

## What the website cameras do (the behaviour to reproduce)

### AR view (a card's own camera, `/c/<id>?ar=1`)
Data from the API (same endpoints the app already has or can add in `src/api/client.js`):
`getPublicProfile(clientId, card)`, `getPublicArLayout(clientId, card)`, `getPublicArIcons()`, `getAttributeDefinitions()` (entries with
`arComponent`), `getPublicArCards(clientId)` (card numbers that have AR, for multi-card).

1. Camera opens first; loading text "Starting camera", then "Preparing tracking data", then tracking starts.
2. Tracking target = the card face picture, built from the profile + that card's layout (`lib/arTargetImage.js`: photo/design, QR, name...).
   One target per card the client owns (unless the link names one `card`). A different card coming into view switches to that card's layout.
3. Content anchored to the tracked card, positions from the saved layout `{x, y, z, scale}` (0-100 canvas, `lib/arProjection.js`):
   - ad banner: video (muted autoplay, loops) or image (`arBannerType`, `arBannerUrl` / `arVideoUrl`);
   - 3D model: glb/gltf/fbx, or a flat image (`arModelType`, `arModelUrl`), with its animation clips played;
   - icon tiles: Huntsworld (always), Instagram/Twitter/WhatsApp/phone/email, plus custom `arComponent` attributes that have a value
     (`lib/arIcons.js` decides which are visible); each tile is a flat card with its icon, tapping opens its link.
4. Touch: drag on the model turns it, two-finger pinch resizes it; taps on tiles are left alone.
5. Errors: camera refused / not available, model failed to load, profile load failed, card paused.

### Magic Camera (`/magic-camera`, and scoped `/magic-camera/<id>`)
1. Gallery mode: tracks many targets at once (Magic Art pieces, Magic Business Cards, Street Art) and plays each one's video/3D on it.
2. Scoped mode: only that client's own Magic Business Card (`card` = which one).
3. Per target: ad video (own sound allowed after the first tap), optional 3D model, positioned pill buttons (social / custom) with themes.
4. Start flow: a "tap to start" in gallery mode, automatic in scoped mode; spinner while preparing; "point the camera at ..." hints.
5. Foreign-card rule: scoped mode only tracks that client's cards.

## Technology plan
- Tracking: Google ARCore **Augmented Images** (Android, via a Kotlin native module). The tracked-card pose it gives replaces MindAR.
- Drawing: OpenGL/Filament inside a native `HuntsArView` (React Native view manager) that renders the camera feed, video planes
  (MediaPlayer into an external texture), glTF models, and icon tiles at the layout positions.
- JS side (React Native): fetch the data (above), build the card target image (react-native-svg / skia to a PNG), pass
  `{ targets: [{ image, layout, video, model, icons }] }` as props, receive events (tracked card changed, tile tapped, errors).
- Needs a device with Google Play Services for AR. Cannot run in Expo Go: every test needs an APK build.

## Phases
1. Native view + ARCore session + camera feed + one tracked card with the ad video. (needs APK build to test)
2. 3D model (glb/gltf; fbx last), animation, drag/pinch.
3. Icon tiles + taps + multi-card switching + loading/error states.
4. Magic Camera scoped mode on the same engine.
5. Magic Camera gallery mode (many targets: build the ARCore image database on the server so the phone does not build it).

## Open points
- ARCore needs distinctive images; cards with big flat areas may track poorly (MindAR has the same issue but copes better).
- Gallery mode has hundreds of targets: a prebuilt database is needed (ARCore `arcoreimg` tool run on the backend).
