# The Website: a Back-office Client on Cloudflare, Never a Station

**Status:** Settled (2026-12-17). Piece 1 of 6 built; pieces 2–6 to come, each on the owner's word.  
**Origin:** The owner, 2026-12-17: "i want to start a website client for leyble-hub, currently we only have android. i have a domain leyblestore.com, we can have hub.leyblestore.com subdomain for it." The plan was settled question by question; the answers are quoted below.  
**Amends:** [ADR 0011](0011-tablets-as-stations-browser-as-dev-tier.md) — the browser is no longer only a development tier: the website is a second production client. What ADR 0011 settled about stations stands, and is made stricter for the website: it is never a station.  
**Code (piece 1):** the switch [`client/src/config/website.js`](../../client/src/config/website.js); the site [`web/worker.js`](../../web/worker.js), [`web/forwarder.js`](../../web/forwarder.js) and [`web/wrangler.jsonc`](../../web/wrangler.jsonc); the server's side [`server/src/lib/websiteClient.js`](../../server/src/lib/websiteClient.js), [`server/src/lib/allowedOrigins.js`](../../server/src/lib/allowedOrigins.js), the version rule in [`server/src/middleware/version.js`](../../server/src/middleware/version.js) and the backstop in `POST /stations/register` ([`server/src/routes/stations.js`](../../server/src/routes/stations.js)); the test print [`client/src/utils/webSerialPrinter.js`](../../client/src/utils/webSerialPrinter.js) and [`client/src/pages/settings/PrinterSection.jsx`](../../client/src/pages/settings/PrinterSection.jsx). Tests: [`client/test/website-client.test.mjs`](../../client/test/website-client.test.mjs), [`server/test/website-client.test.js`](../../server/test/website-client.test.js), [`web/test/worker.test.mjs`](../../web/test/worker.test.mjs).  
**Owner's steps:** [docs/operations/website.md](../operations/website.md).

## Context

Leyble Hub has shipped only as an Android app on the store's tablets. The client is a React
app inside a Capacitor shell, and the same code already runs in a browser as a developer
preview (ADR 0011). The owner wants a website for the back-office work done at a computer:
"mostly i would say management of data ... most of the time the user will spend its time in
AR or incoming spplies ... the website user can be me, or jayel."

Five facts shape how:

1. **The server is API-only** and lives at a different site from `leyblestore.com` (Northflank
   for production, Render for staging). A browser signs in with an HTTP-only cookie marked
   `SameSite=Strict`, so that cookie would never travel from `hub.leyblestore.com` to the
   server's own address.
2. **The minimum build check** refuses any client below the build the owners set (426). A
   browser reports build 4; production's minimum is far above it.
3. **The app registers as a station on every start** (`POST /stations/register`, ADR 0017):
   it takes a device letter for the signed-in person, permanently, and issues receipt numbers
   from storage on the device. Browser storage can be wiped (ADR 0007), and a letter can never
   be given back.
4. **The printer is reached only through the Android bridge** (`PrinterPlugin.java`, Bluetooth
   serial or WiFi on port 9100). The store has one kind of printer, an 80mm thermal one, and
   two of them.
5. **`leyblestore.com` is already on Cloudflare**, deployed by Cloudflare's own link to its
   GitHub repository.

## Decision

The settled decisions for all six pieces. **Built in piece 1** marks what this piece built;
the rest is recorded so later pieces start from it.

### What the website is

1. **A back-office client for managing data.** Its users are the owner and one other person.
   Built in piece 1: the website build of the same client, with the tablet layout as it is
   (decision 14 below) — nothing was fixed for computer width, because the screens checked at
   1440 wide (sign-in, Dashboard, Outgoing Orders, Settings > Printer) showed nothing broken.
2. **No new orders on the website.** "ideally the website user isn't gonna create new orders,
   but editing orders should be possible. deleting should be possible, editing and deleting
   drafts should be possible but they cannot create order on the drafted order."
   **Built in piece 1:** the website never takes a receipt letter and never issues a receipt
   number (below), and "+ New Order" is not shown. A draft cannot become an order on the
   website — that limit, and the others (photo taking, saving without a connection), are
   **piece 2**. Until then a draft's Save on the website is refused by the receipt-number
   guard with the words "Orders are made on the tablets…", rather than made into an order.
3. **One sign-in per account at a time stays** (ADR 0017 #8): "thats ok-single session
   stays." Signing in on the website signs that account out of its tablet.
4. **Incoming Supplies: entering SIVs from "To enter", no photos added** — "pc user will take
   from the To enter entries, then fill up from there." **Piece 3.**
5. **Printing: the store's printer only, proven during the build** — "we only have store
   printer, so that should get proven in the process." **Built in piece 1:** the test print
   (below). Receipt and list printing from the website are **piece 5**, built only if the test
   print works on the real printer.
6. **Reading a To enter set on the website:** the server's reading alone fills the form, the
   photo shows beside it, and the printed-sum checks still mark what does not add up; with the
   server's reader off or stopped, the person types with the photo beside the form. **Piece 3.**
7. **The WhatsApp Report:** WhatsApp opens with the message typed in, and a button saves the
   SIV's photos to the computer to drag into the chat. **Piece 5.**
8. **The AR on the website shows only what the daily reading and the tablets read** (AR tab,
   each SIV's check). The live AR screen cannot exist on a website: a browser does not let one
   site read another site's page.
9. **The website needs a connection.** Without one it says so and saves nothing; nothing waits
   unsent in the browser (browser storage can be wiped, ADR 0007). **Piece 2.**
10. **"Read now" on the website's AR tab:** the server signs in to the AR and reads on the spot
    (ADR 0021's flow, started on request; one reading at a time; the daily reading keeps
    running; a refused password stops readings as today). This changes decision 8 on that one
    point. **Piece 4.**

### Where it lives

11. **On Cloudflare, two addresses, each built from its own branch.**
    `hub-staging.leyblestore.com` shows staging and is built from `staging`;
    `hub.leyblestore.com` shows production and is built from `main`. The site **forwards
    `/api/*` to the Hub's server**, so the browser sees one origin, the HTTP-only cookie
    travels, and the server's sign-in stays exactly as it is. Connecting the repository in
    Cloudflare is the owner's step.
    **Built in piece 1, for staging only:** one Cloudflare Worker per address
    (`web/worker.js`, with what it does in `web/forwarder.js`): static assets from the client's website build with the single-page
    fallback, and the forwarder. `web/wrangler.jsonc` holds the shared settings and an
    `env.staging` (the address and `API_ORIGIN = https://leyble-hub.onrender.com`); there is no
    workers.dev address and no preview address. Production is a later switch-on (piece 6): an
    `env.production` block, commented out in the file, plus a second Worker built from `main`.
    Nothing is routed or deployed for production now.
12. **Sign-in only.** New accounts are still made in the Android app (ADR 0024). **Built in
    piece 1:** the website has no `/signup` route and no "Create an account" link.
13. **A Cloudflare gate in front of both addresses** (Cloudflare Access): Cloudflare emails a
    one-time code to an approved address before the site shows at all. It guards the website's
    addresses only; the server's own address stays reachable as today, for the Android app.
    Setting it up is the owner's step ([docs/operations/website.md](../operations/website.md)).
    **Built in piece 1:** the steps, and no workers.dev or preview address that could go
    around the gate.
14. **Layout: the tablet layout as it is,** fixing only what looks broken at computer width.

### How piece 1 is built

- **One build-time switch, `VITE_WEBSITE=on`,** set only by the website's build
  (`web/package.json`'s `build`). It is off in the Android build and in the developer preview,
  and every website path is behind it — so the Android build reads exactly as before. Like
  `V25_OFFLINE_CORE`, functions that branch on it take an explicit `website` argument so the
  tests can drive both sides.
- **The website asks its own address** (`/api/v1`), whatever `VITE_API_URL` a `.env` file holds,
  and **keeps no token in the page**: it signs in on the cookie alone. The login answer still
  carries the token for the Android app; the website does not keep it.
- **The forwarder** passes each `/api/*` request on with its method, path, query, body and
  cookie, and sets `X-Leyble-Client: website` (overwriting any copy the browser sent). It drops
  any `Authorization` header and the Access gate's own cookie and header. The server's answer
  comes back as it is, Set-Cookie included.
- **The server lets the website in** with no new hosting setting: the two website addresses
  are on the origin allow-list in code (`lib/allowedOrigins.js`), on both servers. The staging
  site forwards only to staging and the production site only to production.
- **The minimum build check — the website's own rule.** A request **marked by the forwarder
  and signed in by cookie, never by Bearer**, is not asked for a build number. Why: the minimum
  exists to stop an installed Android app that has not updated; the website has no installed
  copies — Cloudflare rebuilds it from its branch on every push and the page itself is never
  cached (`Cache-Control: no-cache`), so a page load always runs the current build. The
  website's version gate in the client does not ask the build question either.
  **The Android rule does not loosen:** an Android request always signs in with Bearer and never
  carries the mark, and a request carrying Bearer is never read as the website's even with the
  mark. A browser without the mark is still refused on a production server. All of this is
  pinned by `server/test/website-client.test.js`.
- **Never a station.** On the website, `ensureStationRegistered` and `issueReceiptNumber` refuse
  before anything is read, written or sent; the signed-in shell does not try. The server refuses
  `POST /stations/register` from a website request (`403 website_not_a_station`) as a backstop,
  because a letter is permanent and a browser's would be burnt for good. Settings > This device
  says the website has no receipt number.
- **The test print.** On the website, Settings > Printer has **Test print**: the test page the
  tablets print (`printerTestPageEscPos`), sent from Chrome or Edge to the printer's paired
  Bluetooth serial port through the browser's serial port access (Web Serial). Chrome lists a
  paired Bluetooth Serial Port Profile device in its port chooser on desktop (natively since
  Chrome 117, or as the COM port Windows makes for it), with no filters needed; Firefox and
  Safari have no Web Serial
  ([Chrome: serial](https://developer.chrome.com/docs/capabilities/serial),
  [Chrome: serial over Bluetooth](https://developer.chrome.com/blog/serial-over-bluetooth)).
  The screen says one of four things, in short words: this browser cannot do it; no printer
  picked; sent; or the error as the browser gave it. Nothing fails silently, because this
  result decides whether piece 5 is built.
- **Browser protections on every response** (the Worker runs first for every request): a
  content security policy allowing scripts and connections from the site itself only and no
  framing; `X-Frame-Options: DENY`; `X-Content-Type-Options: nosniff`;
  `Referrer-Policy: same-origin`; a permissions policy allowing the serial port to the page
  itself and nothing else of note; same-origin opener and resource policies; HSTS.

## Considered Options

- **Where it lives — B. the Hub's own server serves the website.** Rejected: the server was
  made API-only on purpose, and Render's free staging server sleeps, so the staging page would
  take about a minute to open.
- **Where it lives — the website calls the server's address directly.** Rejected: the
  `SameSite=Strict` cookie does not travel between different sites, so sign-in would need a
  token kept in the page, which the project's security rules forbid.
- **The server learns the website by its `Origin` alone.** Rejected: a browser sends no Origin
  on a same-origin GET, so most of the website's reads would look like anyone's. The
  forwarder's mark is on every request.
- **The website reports a high build number to pass the check.** Rejected: it would be a lie
  the server could not tell from an Android app, and it would pass a browser talking to the
  server directly.
- **Selling from the website (a full app).** Not chosen by the owner (decision 2). It would make
  the browser a station holding receipt numbers in storage that can be wiped.
- **Sign-up on the website (B).** Rejected: the website is reachable by anyone and only needs a
  way in for accounts that already exist.
- **Security — B. a limit on wrong passwords at sign-in; C. a website sign-in that ends after
  30 days.** Offered and not chosen ("A only"). Not built, and not to be raised again.
- **Working offline like the tablet (B).** Rejected: changes would wait in browser storage that
  can be wiped.
- **Its own computer layout (B), designed first.** Not chosen now; a computer layout for the AR
  and Incoming Supplies screens can follow once the website has been used.
- **Printing through the browser's print window only.** That path already exists
  (`usePrintReceipt.js`) and prints to the computer's own printers, but the store has only its
  Bluetooth receipt printers. The serial port is the only way to them from a browser.
- **A test print over the printer's WiFi port 9100.** Not possible: a browser cannot open a
  network socket to a printer.

## Consequences

- **The Android build is unchanged.** It never sets `VITE_WEBSITE`, so it never takes any
  website branch; the server's Android rule and station registration are as before, and the
  tests pin both sides.
- **Signing in on the website signs that account out of its tablet** (ADR 0017 #8). The tablet
  is asked to sign in again on its next request; nothing it holds is lost.
- **A tab left open runs the code it loaded** until it is reloaded. The server lets it through
  regardless; a reload always fetches the current build.
- **The website is only as fast as the server it forwards to:** Render's free staging server
  sleeps when idle, so the first sign-in on staging after a quiet spell can time out once and
  work on the next try.
- **The test print is proven only up to the port here** (a stand-in port in the tests). Whether
  the real printer prints is the owner's test with the spare printer at home; the screen says
  what happened.
- **Owner's one-time steps:** connect the repository in Cloudflare, set the build, add the
  address, and put the Access gate in front of it
  ([docs/operations/website.md](../operations/website.md)). No setting is typed into Render or
  Northflank for this piece.
