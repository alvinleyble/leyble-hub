# Appium on-device UI tests

Scripted taps/typing against the real Leyble Hub Android app (Capacitor-wrapped React) on a
booted emulator or device — for exercising real device/WebView behavior and actual on-screen
state that the JVM/unit test suites (`server/`, `client/test/`, `audit-client.test.mjs`) can't
reach. This is a **manual/on-demand tool, not a CI gate** — see "Why this isn't in CI" below.

## What's here

- `tests/login.test.mjs` — log in with one person's own account and confirm the Dashboard
  renders. (There is no profile picker any more — ADR 0017 §5 deleted it; the Dashboard is
  the first thing after a successful sign-in.)
  Since ADR 0017 #7 the login screen ALSO lists the accounts this device has already signed
  in successfully, above the email/password form — tapping one switches to it with no
  password and no server round trip, which is what has to work during a blackout. The form
  is unchanged and still the only way a NEW account reaches a device, so `loginAs` drives it
  exactly as before.
- `tests/personnel.test.mjs` — the Personnel screen is never shown (no tab, `/personnel`
  lands on the Dashboard) with "Show everything" off or on, and the device still holds the
  synced personnel data. It adds one made-up person through a throwaway local backend
  (`TEST_API_URL`) before signing in, so never point it at a shared database.
- `tests/dashboard.test.mjs`, `orders.test.mjs`, `inventory.test.mjs`, `customers.test.mjs`,
  `tickets.test.mjs`, `audit.test.mjs` — one basic
  test per core screen: its list loads with real data, a filter/search control narrows it (or
  the screen's closest equivalent — see each file's header comment for screens where none
  applies or a substitution was made), and opening an item shows its detail view. Use any of
  these as the template for a new test.
- `tests/trimmed-default.test.mjs` — the trimmed app a fresh install starts in (Settings'
  "Show everything" off): five tabs, Incoming among them, Settings alone in the menu, no In Transit / Delivered /
  Closed on Outgoing, no stock counts on Inventory, a hidden screen's route landing on
  Outgoing; then the switch on brings it all back and off trims it again.
- `tests/concurrency.test.mjs` — two-device ADR 0019 coverage: one device saves an order
  edit while the other still holds its revision, then verifies the second device sees the
  stale-write message instead of silently overwriting the first change.
- `tests/truckload.test.mjs` — two devices, one throwaway local backend: the phone and the
  tablet each type one SIV of the same truck from the Incoming list, both with no connection;
  each SIV starts the truckload of its Load No on its own device, and after both sync they are
  one truckload (joined by Load No, leading zeros ignored) with each SIV's stock added once. Same recipe and env as the
  product-code clash run below, plus `TEST_ARTICLE_NO` (an article number with a remembered
  match) and `LOGIN_PASSWORD` if the throwaway accounts do not use the default.
- `tests/photofill.test.mjs` — Incoming papers by photo on one device (`DEVICE_UDID`) against a throwaway local backend (`TEST_API_URL`,
  `TEST_OUTPUT_DIR`): "+ New SIV" takes each set of photos to "To enter", and the test opens
  it from there on the same device (`helpers/toEnter.js`); one photo from the device camera
  (the emulator's made-up scene comes back and is refused), then invented papers of one truck picked in the system photo
  picker — rendered by `fixtures/make-photofill-papers.mjs`, pushed to the device and
  removed again afterwards — read, reviewed (the load manifest set aside, the one day
  question answered), confirmed; checks both SIVs are on the truckload of their Load No,
  stock went up by each article's cases, and the photos reopen full screen. It creates
  four throwaway products for the match question, so never point it at a shared database.
- `tests/manifest-check.test.mjs` — the load manifest's papers check, on one device
  (`DEVICE_UDID`) against a throwaway local backend (`TEST_API_URL`,
  `TEST_OUTPUT_DIR`, `SHOT_PREFIX`): one invented truck's manifest and both its SIVs picked in
  one go, then a second truck's manifest with one SIV missing; checks nothing is asked about
  the manifest and Confirm is never held, and that the truckload says "Load manifest · All
  papers in", then names each short article and its cases. With
  `SECOND_READER_STAND_IN_FILE` (the backend started with `SECOND_READER=stand-in`) the
  second reader reads the manifest too. Same throwaway products as photofill.
- `tests/siv-returns.test.mjs` — what went back on the truck, on one device (`DEVICE_UDID`) against a throwaway local backend (`TEST_API_URL`,
  `TEST_OUTPUT_DIR`): an invented SIV with a BO, its deposit typed and empties of a size
  never used before (asked once); checks what PartnerKonnect should ask and the due date
  follow the typing, the server works out the same amount, the size is remembered, and the
  list by SIV finds it by its Delivery No typed with a leading zero. It creates one
  throwaway product and article match, so never point it at a shared database.
- `tests/siv-archive.test.mjs` — archived SIVs, on one device (`DEVICE_UDID`) against a throwaway local backend (`TEST_API_URL`, `TEST_OUTPUT_DIR`):
  enters through the API an invented SIV whose truck came 75 days ago, with a made-up photo
  of its paper larger than 1,600 px, and one from today; checks the photo is still full size
  (a photo is kept by the day it was added, not the truck's — ADR 0023); then checks the old
  SIV is off the first screen, listed by Filters → SIVs → Archived, and opens with its photo. It creates one
  throwaway product and article match, so never point it at a shared database.
- `tests/price-history.test.mjs` — Coca-Cola's price history on one device against a
  throwaway local backend (`TEST_API_URL`, `TEST_OUTPUT_DIR`): an invented product and the
  first SIV of an invented article go in through the API, the second SIV is typed on the
  device (the item shows "up" before it is confirmed), then the list of Coca-Cola articles,
  the product's Price history in Inventory, and a change to Our price showing on it. It
  creates a throwaway product, so never point it at a shared database.
- `tests/partnerkonnect.test.mjs` — PartnerKonnect inside the app, on one device, against
  a **made-up** PartnerKonnect (`fixtures/partnerkonnect-site.mjs`) — never the real site.
  Sign in by typing on the made-up page, save it with the emulator fingerprint, open the
  statement (read by itself, saved with the Offsetting Summary), close the screen (signed
  out), sign in with one tap, then: a saved login the site turns down is forgotten and not
  submitted again, a changed header reads "Couldn't read the statement", Settings forgets a
  saved login, and the invented password is nowhere in the phone's log. The PartnerKonnect
  check rides along: the first reading's bar says "Checked 0 of 5 bills"; then it enters
  invented SIVs through the API (it creates a product only if none exists, and voids the
  SIVs a run before left) and checks the bar's counts and pesos, the full list with "Not
  entered" and "Others" unfolded, a differing bill's working and reason, and each SIV's
  outcome on Incoming Supplies' first screen, the sheet. Never point it at a shared database. See
  [PartnerKonnect](#partnerkonnect-made-up-site-one-device) below for the build it needs.
- `tests/ar-daily-reading.test.mjs` — the server's own daily reading of the made-up AR,
  set up from Settings; see [AR daily reading](#ar-daily-reading-made-up-site-server-side).
- `helpers/driver.js` — connects to Appium, switches into the Capacitor WebView context, and
  `withSession(fn)` wraps both plus session teardown around a test body. `DEVICE_UDID` picks
  the device for every single-device suite (without it, Appium's `--default-capabilities`
  decides), and `APPIUM_PORT` the Appium server (default 4723).
- `helpers/devices.js` — `testDevice()` / `twoTestDevices()`: the device(s) a suite that
  switches Wi-Fi off, pushes photos or fills in invented data may run on — named outright
  in `DEVICE_UDID` (or `DEVICE_A_UDID` + `DEVICE_B_UDID`, two different ones), and an
  emulator, any emulator. There is no default device.
- `helpers/auth.js` — `loginAs(driver)` (the login flow every test starts from; defaults to
  `josie@leyblestore.com`, pass `{ email }` to drive the suite as Alvin or Luis — all three
  accounts share the same password),
  `switchAccount(driver, email)` (ADR 0017 #7 — the two-tap, no-password switch between
  accounts this device already remembers) and
  `navigateTo(driver, 'orders')` (opens the nav drawer and taps a screen's link — see "How
  screen tests navigate" below) and `showEverything(driver)` (turns Settings' "Show
  everything" switch on, which `pm clear` resets to off — call it before reaching Incoming,
  Tickets, Audit Log, the later order stages or stock counts; the personnel (to prove
  Personnel stays hidden even then), tickets, audit and concurrency tests do, and orders does when Pending and Cancelled are
  both empty).
- `helpers/ui.js` — small `data-testid`-based query/click helpers (`waitForTestId`,
  `clickTestId`, `allTestId`, `assertCount`, `waitForCountSettled`) used across every test,
  and the ones for a list drawn twice (below): `clickFirstVisibleTestId`, `textsOfTestId`,
  `visibleTexts`.
- `package.json` — `appium` (the WebDriver-protocol server), `appium-uiautomator2-driver` (the
  Android driver), `webdriverio` (the client library the tests are written against).

## `data-testid` hooks

Every screen's list container, filter/search control, list item, and detail-view root carry a
`data-testid` (e.g. `orders-list`, `orders-search-input`, `orders-row`, `order-detail`) so tests
don't depend on visible copy or DOM structure — grep the relevant `client/src/pages/**` file for
`data-testid` to see a screen's hooks. Navigation carries them too: `nav-link-<path>` (e.g. `nav-link-orders`) on each
top tab and each menu link, and `nav-menu-button` on the hamburger that opens the menu
(Settings, plus Tickets and Audit Log once "Show everything" is on).

**Every list is drawn twice** (the V3.5 Pocket pattern in CLAUDE.md): the phone cards,
then the tablet/desktop table, each hidden at the other width, both carrying the row's
testid. Counting rows is fine at any width, but never tap or read the *first* match — on a
wide tablet that is the hidden card ("element not interactable", or `""` from
`getText()`). Tap with `clickFirstVisibleTestId`; read a hook that sits on the cards only
(`tickets-status-badge`, `audit-action-badge`) with `textsOfTestId`, which reads
`textContent` and holds at every width.

Nothing here touches `client/` or `server/`'s own build or test setup. The one thing it does
depend on outside this directory is a debug-build-only Android networking override — see
"How the debug build reaches your local backend" below.

## One-time setup

1. Android Studio installed (bundles the JDK + Android SDK Gradle needs) and at least one AVD
   created. This repo was scouted/shipped against `Medium_Phone` (API 37, `google_apis_playstore`,
   arm64-v8a) — any recent AVD should work the same way.
2. `cd e2e/appium && npm install`. This also pulls in the `uiautomator2` Appium driver as a
   dependency; `npx appium driver list --installed` should show `uiautomator2` without needing
   a separate `appium driver install` step.
3. In `server/.env`, make sure `DEV_CORS_EXTRA_ORIGINS` includes `http://localhost` (comma-
   separated, alongside whatever else is already there). The debug build's WebView origin is
   `http://localhost` (see below) and the API's CORS allow-list needs to recognize it —
   `server/src/index.js`'s allow-list already covers the production Capacitor origins
   (`https://localhost`, `capacitor://localhost`); this is the one addition needed for local
   testing.

## Running a test

```bash
# 1. Boot the emulator headed (visible), matching this fleet's on-device QA convention —
#    NOT -no-window.
~/Library/Android/sdk/emulator/emulator -avd Medium_Phone -no-snapshot -gpu swiftshader_indirect
# wait for it to finish booting:
adb wait-for-device
until [ "$(adb shell getprop sys.boot_completed | tr -d '\r')" = "1" ]; do sleep 2; done

# 2. Start the backend, pointed at the dev database as usual.
cd server && node src/index.js

# 3. Build and install the debug APK pointed at your local backend.
#    NOTE: client/.env.production's VITE_API_URL outranks client/.env.local under vite build
#    (which defaults to production mode). You must pass VITE_API_URL on the command line to bake
#    the emulator loopback alias (http://10.0.2.2:3000) into the web bundle:
cd client && VITE_API_URL=http://10.0.2.2:3000 npm run android:sync   # vite build && cap sync android
cd android && ./gradlew assembleDebug
adb install -r app/build/outputs/apk/debug/app-debug.apk

# 4. Start the Appium server. The --allow-insecure flag is REQUIRED — without it, switching
#    into the app's WebView fails with "No Chromedriver found that can automate Chrome
#    '<version>'" even though appium:chromedriverAutodownload is set in the test's
#    capabilities. Appium 3's insecure-feature gate needs the flag scoped to the driver name
#    (uiautomator2:...) — a bare --allow-insecure chromedriver_autodownload is rejected at
#    server boot.
cd e2e/appium
npx appium --base-path /wd/hub --allow-insecure uiautomator2:chromedriver_autodownload

# 5. In another terminal: clear the app's persisted login (see "Clean state" below), then run
#    a test — any of the `test:*` scripts in package.json (test:login, test:dashboard,
#    test:orders, test:inventory, test:customers, test:personnel, test:tickets,
#    test:audit, test:concurrency, test:trimmed-default). Every non-login test logs in for itself first
#    (helpers/auth.js), so `pm clear` before each of them matters the same way it does for
#    test:login.
adb shell am force-stop com.leyble.hub
adb shell pm clear com.leyble.hub
cd e2e/appium
npm run test:login
```

Expected output:

```
Found webview context: WEBVIEW_com.leyble.hub
PASS: found a "Sign in" button on the login screen
PASS: Dashboard heading visible after signing in as josie@leyblestore.com — login flow verified end to end

ALL ASSERTIONS PASSED
```

### Clean state matters

`login.test.mjs` uses `appium:noReset: true` (so it attaches to the app you installed rather
than reinstalling/wiping it on every run — useful if you're also poking at the device by hand).
That means a **successful login persists** across runs: the JWT lives in
`@capacitor/preferences`, which survives `am force-stop`. Re-running without `pm clear` lands
directly on `/dashboard` and the test's login-form selectors report "no such element" because
there's no login form to find. Always `pm clear com.leyble.hub` before a login-flow run.

`pm clear` also wipes the remembered-accounts list (ADR 0017 #7) and every device letter the
app holds, since all of it lives in the same `@capacitor/preferences` store. That is what you
want before a login-flow run, and it is the thing to remember when testing the switcher: a
cleared device remembers nobody, so each account you want to switch between has to sign in
once, with the backend reachable, before the two-tap switch exists at all.

## How the debug build reaches your local backend

Two independent Android rules plus a Vite build precedence rule would otherwise block a debug APK from talking to a backend on
your own machine (`http://10.0.2.2:<port>`, the emulator's host-loopback alias):

1. **Cleartext (plain HTTP) is blocked by default** above API 28 (`targetSdkVersion` here is
   36) unless a network security config says otherwise.
2. **Mixed content is blocked independently of (1).** Capacitor's `androidScheme: "https"`
   (`client/capacitor.config.json`) makes the production app's WebView load its own pages from
   `https://localhost`; a page loaded over HTTPS fetching plain `http://` is blocked by
   Chrome/WebView itself, separate from the Android-level cleartext rule.
3. **Frontend API URL configuration (`VITE_API_URL`).** By default, `vite build` runs in
   production mode where `client/.env.production`'s `VITE_API_URL` outranks `client/.env.local`.
   To target your local backend running on your development host machine, you must explicitly
   supply `VITE_API_URL=http://10.0.2.2:3000` on the command line when running `android:sync`:
   `cd client && VITE_API_URL=http://10.0.2.2:3000 npm run android:sync`. Without this override,
   the APK bundle bakes in the remote production API URL instead of your local development server.

The fix is scoped to the **debug build variant only**, via Android's standard source-set
override mechanism — Gradle merges `src/debug/*` on top of `src/main/*` for `assembleDebug`,
and this never runs for `assembleRelease`/`bundleRelease`:

- [`client/android/app/src/debug/AndroidManifest.xml`](../../client/android/app/src/debug/AndroidManifest.xml)
  adds `android:networkSecurityConfig="@xml/network_security_config"` to `<application>`.
- [`client/android/app/src/debug/res/xml/network_security_config.xml`](../../client/android/app/src/debug/res/xml/network_security_config.xml)
  permits cleartext to `10.0.2.2` only.
- [`client/android/app/src/debug/assets/capacitor.config.json`](../../client/android/app/src/debug/assets/capacitor.config.json)
  is a static, checked-in copy of the root `client/capacitor.config.json` with
  `androidScheme` flipped to `"http"`. Android's asset merger prefers a build-type source
  set's file over `src/main`'s for the same path, so this file — not the real (gitignored,
  `cap sync`-generated) `src/main/assets/capacitor.config.json` — is what ships inside a debug
  APK. **If you ever change `appId`, `appName`, or `webDir` in the root
  `client/capacitor.config.json`, update this file to match** — it's a static duplicate, not
  generated, and there's no build step keeping the two in sync.

Verified (see the PR this shipped in for the full trail): `unzip -p app-debug.apk
assets/capacitor.config.json` shows `"androidScheme": "http"` in a debug build, while
`./gradlew processReleaseMainManifest` produces a manifest with **no**
`networkSecurityConfig` attribute at all, and the release-merged
`capacitor.config.json` still says `"https"`. The production app's networking behavior is
completely untouched by any of this.

Physical device testing (rather than the emulator's `10.0.2.2` alias) would need `adb reverse`
plus adding that alias/IP to the debug network security config — not set up here since the
scout/ship work only covered the emulator.

## Multi-device / staging build

Use this path for the two-device ADR 0019 concurrency test. Both devices need one shared,
reachable backend, so build the debug APK against the staging API instead of an emulator's
local-host alias:

```bash
cd client && npm run android:sync:staging
cd android && ./gradlew assembleDebug
# Install app/build/outputs/apk/debug/app-debug.apk on each target device/emulator.
```

The baked API URL is **`https://leyble-hub.onrender.com`**. It is HTTPS, so the
cleartext-networking workaround is not needed for this build's *requests* to the API. The
checked-in `debug/` cleartext configuration is additive and does not hurt. This remains the
**debug** APK variant (`assembleDebug`): keep the `androidScheme` flip in
`android/app/src/debug/assets/capacitor.config.json`; it is still required for every debug APK.

That same `androidScheme` flip is a separate concern from the point above, though, and it DOES
matter here: it sets the WebView's own *origin* (what pages inside the app are served from) to
`http://localhost`, regardless of the API's own scheme. The staging Render service's CORS
allow-list (`server/src/index.js`) doesn't recognize that origin by default — `DEV_CORS_EXTRA_ORIGINS`
would normally cover it, but that's gated to `NODE_ENV !== 'production'` and Render sets
`NODE_ENV=production` on staging. **Before running this against staging**, set
`STAGING_CORS_EXTRA_ORIGINS=http://localhost` in the Render dashboard for the `leyble-hub-api`
staging service (see `render.yaml`) — it's a separate, unconditional extension point, deliberately
never set on production. Without it every request (including the initial `GET /auth/me` on app
launch) fails as a CORS error that the client can't distinguish from being offline, and both
devices sit on the login screen's "You're offline" message.

The staging backend uses the development Supabase database
**`yzopwoquzfnyqdmuookw`**. Concurrency tests write there — **never production**.

Set both device serials before running the concurrency test — any two devices, emulators or
real ones; there are no defaults:

```bash
export DEVICE_A_UDID=emulator-5556
export DEVICE_B_UDID=emulator-5560
cd e2e/appium && npm run test:concurrency
```

`DEVICE_A_UDID` and `DEVICE_B_UDID` are required for a real two-device run. The test signs its
two devices into Josie and Luis by default because each account has one active session; optional
`DEVICE_A_EMAIL` and `DEVICE_B_EMAIL` overrides must name different staging accounts.

### Product-code clashes (two devices, throwaway local database only)

`tests/product-code-clash.test.mjs` uses the same multi-device harness, on any two
emulators (device A is called the phone, device B the tablet). It disables Wi-Fi and
mobile data on those devices while entering each product through Inventory → Add Product,
then reconnects them in order. Never point this test at a shared/production database.

1. Start a migrated **throwaway local** backend with Josie, Luis and Alvin activated
   (password `leyble123`). Build/install a debug APK against it using the local-backend
   recipe above, with `VITE_API_URL=http://10.0.2.2:<port>` and
   `VITE_V25_OFFLINE_CORE=on` on the build command line.
2. Clear only the two test devices before the run. Start Appium with
   `--default-capabilities '{"appium:udid":"emulator-5556","appium:uiautomator2ServerInstallTimeout":120000,"appium:uiautomator2ServerLaunchTimeout":120000,"appium:adbExecTimeout":120000}'`
   in addition to the flags above. These longer startup limits accommodate cold-booted
   emulators on a loaded host; the app's own API timeout is unchanged.
3. Run:

   ```bash
   DEVICE_A_UDID=emulator-5556 DEVICE_B_UDID=emulator-5560 \
   TEST_API_URL=http://localhost:<port> TEST_OUTPUT_DIR=/absolute/proof/path \
   npm run test:product-code-clash
   ```

The run verifies automatic adoption when the name, price and any entered initial stock
match (one server product, both queues empty), Needs attention for the same name with a different
price (₱999 vs ₱200, both prices shown; explicit adoption keeps ₱200), different-name
attention with both names and both actions, explicit adoption on the tablet, and changing
the code on the phone. It saves `tablet-product-price-clash.png`,
`tablet-product-code-clash.png` and `phone-product-code-clash.png` under the output
folder's `screenshots/`. Fixtures remain in the throwaway database; destroy that database
when finished. The test restores connectivity and tears down its automation sessions.

### PartnerKonnect (made-up site, one device)

The PartnerKonnect screen only ever opens `https://partnerkonnect.ccbp.com.ph` (ports 1007
and 443). A **debug** build can be given one test address instead, read from the
environment when Gradle builds it; a release build never has one.

1. Start the made-up site: `npm run partnerkonnect-site` (sign-in page and the portal home
   a sign-in lands on at `:18007`, the statement's pages on `:18443`; every login, customer and
   amount on it is invented).
2. Build the debug APK against your throwaway backend as above, with the site's address:

   ```bash
   cd client && VITE_API_URL=http://10.0.2.2:<port> VITE_V25_OFFLINE_CORE=on npm run android:sync
   cd android && PK_TEST_LOGIN_ORIGIN=http://10.0.2.2:18007 PK_TEST_APP_ORIGIN=http://10.0.2.2:18443 \
     ./gradlew assembleDebug
   ```

3. Give the emulator a PIN and a fingerprint: `adb -s <serial> shell locksettings set-pin 1357`,
   then Settings → Security → Fingerprint (or `am start -a android.settings.FINGERPRINT_ENROLL`),
   entering the PIN and running `adb -s <serial> emu finger touch 1` until it says
   "Fingerprint added". The test touches the same finger at each prompt.
4. `pm clear`, then:

   ```bash
   DEVICE_UDID=emulator-5556 TEST_API_URL=http://localhost:<port> PK_SITE=http://localhost:18443 \
     TEST_OUTPUT_DIR=/absolute/proof/path SHOT_PREFIX=phone npm run test:partnerkonnect
   ```

5. With the PIN removed (`adb -s <serial> shell locksettings clear --old 1357`), run it again
   with `PK_NO_LOCK=1`: it checks only that a typed login is not offered for saving and the
   screen says to set a screen lock.

Screenshots land in the output folder's `screenshots/`, prefixed with `SHOT_PREFIX`.

### AR daily reading (made-up site, server side)

`tests/ar-daily-reading.test.mjs` — Settings > AR daily reading: a made-up login the site
refuses is said in Settings and in the Needs Attention details, the right one brings a
reading onto the AR sheet without the AR screen opening, and a changed sign-in page is a
failed day of its own kind. Here the **server** signs in, so the throwaway backend is
started pointing at the made-up site, with a throwaway secret you generate for the run:

```bash
AR_LOGIN_SECRET="$(openssl rand -hex 32)" AR_TEST_ORIGINS=http://127.0.0.1:18007,http://127.0.0.1:18443 \
  DATABASE_URL=<throwaway> node server/src/index.js
```

`AR_TEST_ORIGINS` is refused when `NODE_ENV=production`. Then, with the made-up site running
and any debug build, `pm clear` and
`DEVICE_UDID=… TEST_API_URL=http://localhost:<port> PK_SITE=http://localhost:18443 TEST_OUTPUT_DIR=… npm run test:ar-daily-reading`.
No PIN or fingerprint is needed.

## Adding a new test

1. Copy the shape of an existing screen test (e.g. `tests/orders.test.mjs`): wrap the body in
   `withSession(async (driver) => { ... })` from `helpers/driver.js` (connects, switches into
   the `WEBVIEW_com.leyble.hub` context, tears the session down afterwards), call
   `loginAs(driver)` from `helpers/auth.js` to start authenticated on `/dashboard`, then
   `navigateTo(driver, '<path>')` to reach the screen through the nav drawer.
2. Prefer `data-testid`-based selectors (`helpers/ui.js`'s `waitForTestId`/`clickTestId`/
   `allTestId`) over visible text or structural XPath — every screen's list container,
   filter/search control, list item, and detail-view root already carry one (see "`data-testid`
   hooks" above). Add a new one, following the existing `<screen>-list` / `<screen>-<field>`
   naming, if the screen you're covering needs a hook that doesn't exist yet — that's a markup
   attribute only, no behavior change.
3. A native (non-WebView) interaction — e.g. a system permission dialog, or eventually a native
   plugin screen — doesn't need the context switch; drive it directly against the default
   `NATIVE_APP` context with the same `driver.$()` API but Android accessibility-id / resource-id
   selectors instead of CSS/XPath.
4. Register a script in `package.json` (`"test:<name>": "node tests/<name>.test.mjs"`) so the
   run sequence in this README stays copy-pasteable.

## Why this isn't in CI

It needs a headed emulator, a running backend against a real (dev) database, and an installed
APK — none of which fit the existing JVM/unit-test CI shape, and unlike those suites this one
has real flake surface (WebView attach timing, orientation-dependent click behavior — see the
`execute()`-based click in `login.test.mjs` for a workaround already needed once). Treat it like
manual emulator QA today: something a person (or an agent under explicit instruction) runs
before/after a risky change, not something blocking every PR.
