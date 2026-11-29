# Baby Monitor

A serverless, browser-only baby monitor PWA. Two devices pair by exchanging a QR code, then send
and receive video and audio over a direct, encrypted WebRTC connection on the local network.

The current build covers Milestones 0, 1, 2, 3, 4 and 5 from the
[concept](docs/babyphone-concept.md): a compact data-channel handshake by QR code or copy/paste,
media negotiated over that encrypted channel, parent controls for video, audio, frame rate,
resolution, bitrate, microphone gain, noise suppression, automatic gain and volume, operation
features for long-running use, and parent presentation controls. The child reports the values that
actually took effect. Both devices exchange an automatic RTT ping every two seconds.

M3 adds a screen Wake Lock, a black fullscreen child display that either device can switch on,
a three-channel health model, and automatic ICE restart attempts while the data channel still
works. A slow control channel is an amber warning; a missing audio or video stream is a red,
repairable alert. M4 adds 90° rotation, 1–4× digital zoom, drag/pinch panning,
Picture-in-Picture and a fullscreen video toggle, including a canvas pipeline that keeps the
transformed view in the PiP window.
M5 adds an install prompt, offline app-shell caching, CSP and referrer meta tags, recommended
security headers for header-capable hosts, and dependency-audit/PWA checks in CI.

## Pairing

1. Open the app on the child device and choose **Child device**, then tap **Generate pairing
   code**. The child shows a QR code. The camera does not start yet.
2. Open the app on the parent device and choose **Parent device**, then tap **Scan child's code**.
   The parent shows an answer QR code.
3. On the child, tap **Scan parent's answer** and scan that code. Opening the answer step hides
   the child code, because the child cannot detect when the parent has scanned it; **Show child
   code again** restores it if needed. Both devices show a connecting spinner while the data
   channel opens. The child then starts its rear/main camera and negotiates audio and video; both
   sides show the live stream.

A three-node indicator marks the child code, parent code and connection steps. Text codes are
available under a collapsible fallback in each step, and the pairing screens are sized to avoid
vertical scrolling on phone viewports.

The QR code carries only the ICE credentials, DTLS fingerprint and host candidates; the rest of the
data-channel SDP comes from a shared template. It is one small code per direction and expires after
two minutes. A compressed full-SDP fallback still supports chunking if a browser combination needs
it. The scanner reads continuously while the dialog is open; there is no shutter button. It asks for
a 16:9 rear camera and prefers the normal rear lens over a label containing `wide`, `ultra` or
`fisheye`. If the browser exposes several cameras, a **Camera** selector in the scanner lets you
switch. Both devices derive the same six-digit short code from the DTLS fingerprints so you can
compare them out of band.

Once connected, the child can switch between the cameras the browser exposes, for example from an
ultra-wide rear lens to the main camera, without re-pairing. The child first asks for an exact
1280×720 16:9 rear capture, then falls back to ideal constraints if the camera cannot provide it.
It also allows the browser to crop and scale to 16:9. It prefers a normal rear lens over one
labelled wide, ultra, fisheye or telephoto; with generic Android labels it uses the last label in
string order. The **Camera** selector is sorted by label; use it on the child screen to override
the choice. The child's local preview hugs the stream's aspect ratio and has no black letterbox
background.

Either device can stop monitoring. `Stop monitoring` sends an `end` message over the control
channel before closing the peer connection, so the other side stops its tracks, returns to the home
screen, and shows a snackbar with the time the other device ended the stream. Leaving the role view
or firing `pagehide` also tries to send `end`; an abrupt network loss still raises the parent alarm
instead of looking like a clean stop.

The parent device can turn video or audio off and on, change the frame rate,
resolution and bitrate, adjust microphone gain, and enable noise suppression or automatic gain.
Microphone gain goes up to 10× (about +20 dB); the child runs a peak limiter after the gain stage
so quiet sounds get louder without hard clipping. The child stops the camera or microphone track
when it is switched off, so the camera light goes out. The parent also has a playback volume
slider; on iOS the hardware volume may still be the effective control. Each device pings the other
every two seconds and shows the latest round-trip time next to the connection state.

### Parent presentation

The parent video has rotate-left and rotate-right buttons, a 1–4× zoom slider, drag or pinch
panning, and a reset button. Rotation and zoom use a canvas renderer so the displayed region and
the PiP stream stay identical. Digital zoom only enlarges existing pixels; for a strong zoom,
raise the child resolution in the camera controls first. In the normal view the stage hugs the
stream's aspect ratio and has no black letterbox background; fullscreen still uses a black
surface where the screen and stream shapes differ.

The fullscreen button makes the video fill the screen and leaves a small exit button in the
corner. It uses element fullscreen where the browser supports it, native video fullscreen on iOS,
and a fixed in-app overlay as a final fallback. When the view is rotated or zoomed, the raw video
is hidden behind the canvas, so a rotated fullscreen view cannot show both orientations at once.
Drag and pinch zoom keep working while fullscreen; set rotation and the zoom slider before
entering. Where native fullscreen is available, Esc or the back gesture also leaves it. If the
child browser rotates and the camera changes frame size, the parent canvas follows the new
dimensions and keeps its aspect ratio instead of stretching the image.

The Picture-in-Picture button uses the browser's native video PiP when the view is unmodified. When
the view is rotated, zoomed or panned, the canvas is captured with `captureStream()`, the remote
audio track is attached, and that stream is shown in PiP. Transform changes while native PiP is
active close PiP so the new view can be started again. PiP support and behavior vary by browser;
the button is disabled with a short explanation when the API is unavailable.

When the parent app goes to the background, the canvas keeps drawing from the remote video track
instead of relying only on `requestAnimationFrame`, which browsers pause for hidden pages. A
`MediaStreamTrackProcessor` drives the frames where available, with a timer and
`requestVideoFrameCallback` fallback. This keeps the transformed PiP window live when you return to
the home screen.

### Connection health

The parent watches three channels independently. The control channel is `ok`, `delayed` after six
seconds without a pong, or `closed`. Audio and video are each `flowing`, `stalled` or `off`, using
the parent's own `inbound-rtp` counters rather than the child's status alone. A 4-second window
catches a missing picture quickly; audio uses 8 seconds. Startup stays in the `starting` state
until both wanted streams have actually flowed, capped at 60 seconds, so a slow first frame
cannot raise a warning. A short grace when you switch a stream back on avoids transition false
alarms.

A delayed control channel with media still arriving shows an amber banner above the video. It
never covers the controls and clears itself on the next pong. If a wanted stream stops, the red
overlay names what is missing and keeps the surviving stream playing. Use **Restart video** or
**Restart audio** to make the child re-capture that track over the open control channel; you do
not need to pair again. If both streams are lost while the control channel is also down, the app
offers **Re-pair** instead. Child device-side track endings are reported in the next status, so a
camera preempted by another app becomes visible immediately.

No STUN or TURN server is used, so both devices must be on the same local network without client
isolation.

## Install and offline use

The home screen offers **Install Baby Monitor** when the browser fires
`beforeinstallprompt`. The installed app opens standalone and its app shell, fonts and icons are
precached by the service worker. Reloading while offline still shows the home screen and both role
buttons. Pairing and media need a live connection, so monitoring cannot start offline.

On iPhone and iPad, Safari does not expose an install prompt; use **Share → Add to Home Screen**.
The home screen shows the same hint when it detects an iOS browser.

## Security headers

GitHub Pages cannot set custom response headers. The app therefore sets a Content-Security-Policy
and `Referrer-Policy: no-referrer` through `<meta>` tags in `index.html`. The policy allows only
same-origin scripts, fonts and connections, plus inline styles for Vuetify's runtime theme and
blob/data URLs for canvas and media. It does not allow `unsafe-eval`.

`public/_headers` contains the stricter response-header set for hosts that support it, including
Cloudflare Pages and Netlify: CSP with `frame-ancestors 'none'`, HSTS, Permissions-Policy,
`X-Content-Type-Options`, and cross-origin policies. GitHub Pages serves this file as static text
and ignores it. Moving to a header-capable host is required for HSTS and a real
`Permissions-Policy` header.

`npm run audit` checks production dependencies for critical advisories. The current lockfile has
moderate and high advisories against the Vite development server's esbuild dependency; they do not
affect the built app and would require a breaking Vite major upgrade. CI fails only on critical
advisories and prints the rest.

## Long-running operation

- Both devices request a screen Wake Lock while monitoring and re-request it when the page becomes
  visible again. If the browser does not support it, the status row says so. The parent keeps the
  lock while the connection-lost alarm is visible, so the warning stays on screen.
- Either device can switch the child display to a black fullscreen surface. On OLED screens this
  saves power and keeps the room dark. The parent's switch and the child's local switch stay in
  sync through the child's status messages. Double-tap the child screen, or press and hold it, to
  wake it locally.
- The parent unlocks a Web Audio warning tone with the first tap. A slow control channel alone
  shows the amber banner without sound. A missing audio or video stream, or a WebRTC failure,
  opens the red overlay with the tone and a repair action. You can silence the tone while the
  overlay stays visible, or stop monitoring. The tone stops automatically when the cause clears.
- Stopping monitoring on the parent sends an `end` control message before the peer is closed, so
  the child stops its camera and microphone and returns to pairing step 1 without an error. The
  parent also sends `end` on `pagehide`; closing or navigating away is best effort, so the child
  still handles an abrupt channel close as a lost connection.
- On a short network interruption, both sides try an ICE restart over the existing data channel.
  This cannot repair a changed network or a closed data channel; when it fails, the app says so and
  asks for a new pairing.

## Live environments

| Environment | URL                                              |
| ----------- | ------------------------------------------------ |
| Production  | https://peldszus.github.io/baby-monitor/         |
| Staging     | https://peldszus.github.io/baby-monitor/staging/ |

## Development

```bash
npm install
npm run dev
```

| Command                 | Description                                       |
| ----------------------- | ------------------------------------------------- |
| `npm run dev`           | Start dev server at http://localhost:5173         |
| `npm run build`         | Type-check then build for production              |
| `npm run preview`       | Preview production build                          |
| `npm run format`        | Rewrite all files with Prettier                   |
| `npm run format:check`  | Check formatting without rewriting                |
| `npm run lint`          | Run ESLint on all files                           |
| `npm run type-check`    | Run vue-tsc on all source files                   |
| `npm run test`          | Run Vitest unit tests                             |
| `npm run test:coverage` | Run unit tests with V8 coverage                   |
| `npm run test:e2e`      | Run the Playwright two-device pairing test        |
| `npm run test:pwa`      | Build, preview and test the offline PWA shell     |
| `npm run audit`         | Audit production dependencies for critical issues |

Install the Playwright browser once before running E2E tests:

```bash
npx playwright install chromium
```

## Deployment

Every push to `main` builds with `VITE_BASE_URL=/baby-monitor/` and publishes to the root of the
`gh-pages` branch. Every push to another branch builds with
`VITE_BASE_URL=/baby-monitor/staging/` and publishes to the `staging/` folder on the same branch.
Both workflows share a `github-pages` concurrency group. CI also runs the production PWA test
against a real service worker and the offline shell, plus the dependency audit.

GitHub Pages is already configured for this repository (Settings → Pages → Source →
`gh-pages` branch). A fork must enable it once.

See [AGENTS.md](AGENTS.md) for the full build and deployment notes.
