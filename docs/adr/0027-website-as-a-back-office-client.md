# The Website: a Back-office Client on Cloudflare, Never a Station

**Status:** Settled (2026-12-17). Pieces 1 to 5 of 6 built, decision 15 (no first setup, no order history) and decision 16 (no copies kept), and three fixes after staging (receipt numbers shown, "What's new" once, the category row's buttons); piece 6 is to come, on the owner's word.  
**Origin:** The owner, 2026-12-17: "i want to start a website client for leyble-hub, currently we only have android. i have a domain leyblestore.com, we can have hub.leyblestore.com subdomain for it." The plan was settled question by question; the answers are quoted below.  
**Amends:** [ADR 0011](0011-tablets-as-stations-browser-as-dev-tier.md) — the browser is no longer only a development tier: the website is a second production client. What ADR 0011 settled about stations stands, and is made stricter for the website: it is never a station.  
**Code (piece 1):** the switch [`client/src/config/website.js`](../../client/src/config/website.js); the site [`web/worker.js`](../../web/worker.js), [`web/forwarder.js`](../../web/forwarder.js) and [`web/wrangler.jsonc`](../../web/wrangler.jsonc); the server's side [`server/src/lib/websiteClient.js`](../../server/src/lib/websiteClient.js), [`server/src/lib/allowedOrigins.js`](../../server/src/lib/allowedOrigins.js), the version rule in [`server/src/middleware/version.js`](../../server/src/middleware/version.js) and the backstop in `POST /stations/register` ([`server/src/routes/stations.js`](../../server/src/routes/stations.js)); the test print [`client/src/utils/webSerialPrinter.js`](../../client/src/utils/webSerialPrinter.js) and [`client/src/pages/settings/PrinterSection.jsx`](../../client/src/pages/settings/PrinterSection.jsx). Tests: [`client/test/website-client.test.mjs`](../../client/test/website-client.test.mjs), [`server/test/website-client.test.js`](../../server/test/website-client.test.js), [`web/test/worker.test.mjs`](../../web/test/worker.test.mjs).  
**Code (piece 2):** the words and the no-connection rule in [`client/src/config/website.js`](../../client/src/config/website.js), applied in [`client/src/api/client.js`](../../client/src/api/client.js); `enqueue()`'s website branch in [`client/src/offline/outbox.js`](../../client/src/offline/outbox.js); the draft form in [`client/src/pages/orders/OrderCreateModal.jsx`](../../client/src/pages/orders/OrderCreateModal.jsx); the backstop `refuseWebsiteOrder` in [`server/src/routes/orders.js`](../../server/src/routes/orders.js); the forwarder's `hub_unreachable` in [`web/forwarder.js`](../../web/forwarder.js). Tests: [`client/test/website-limits.test.mjs`](../../client/test/website-limits.test.mjs), and piece 2's part of the three files above.  
**Code (piece 3):** the website's "To enter" in [`client/src/pages/incoming/photo/web/webSets.js`](../../client/src/pages/incoming/photo/web/webSets.js) (no React), its review [`WebSetScreen.jsx`](../../client/src/pages/incoming/photo/web/WebSetScreen.jsx) and photo pane [`WebPhotoPane.jsx`](../../client/src/pages/incoming/photo/web/WebPhotoPane.jsx), and the website's list in [`client/src/pages/incoming/ToEnterPage.jsx`](../../client/src/pages/incoming/ToEnterPage.jsx); the SIV saved with no device reference in [`client/src/offline/deliveries.js`](../../client/src/offline/deliveries.js); `guess` and `rekind` on `POST /incoming/photos/:id/reading` in [`server/src/routes/paperPhotos.js`](../../server/src/routes/paperPhotos.js). Tests: [`client/test/website-siv-entry.test.mjs`](../../client/test/website-siv-entry.test.mjs), [`server/test/website-siv-entry.test.js`](../../server/test/website-siv-entry.test.js).  
**Code (piece 4):** the bar [`client/src/pages/dashboard/ArReadNow.jsx`](../../client/src/pages/dashboard/ArReadNow.jsx) on the AR tab ([`ArPanel.jsx`](../../client/src/pages/dashboard/ArPanel.jsx)), its words in [`client/src/utils/arReadNow.js`](../../client/src/utils/arReadNow.js), `readArNow` in [`client/src/offline/arDaily.js`](../../client/src/offline/arDaily.js); the server's `readNow` in [`server/src/lib/arDaily/job.js`](../../server/src/lib/arDaily/job.js), `POST /partnerkonnect/daily/read` in [`server/src/routes/partnerkonnect.js`](../../server/src/routes/partnerkonnect.js), migration [`076_ar_read_now.sql`](../../server/db/migrations/076_ar_read_now.sql). Tests: [`client/test/website-ar-read-now.test.mjs`](../../client/test/website-ar-read-now.test.mjs), [`server/test/ar-read-now.test.js`](../../server/test/ar-read-now.test.js). The rules are [ADR 0021](0021-ar-daily-reading-on-the-server.md)'s amendment.  
**Code (piece 5, printing):** the way to the printer in [`client/src/utils/webSerialPrinter.js`](../../client/src/utils/webSerialPrinter.js) (`sendToSerialPrinter`, `rememberedPrinter`, `choosePrinter`), the website branch of [`client/src/pages/orders/usePrintReceipt.js`](../../client/src/pages/orders/usePrintReceipt.js) and [`client/src/pages/shared/usePrintList.js`](../../client/src/pages/shared/usePrintList.js), the printer card in [`client/src/pages/settings/PrinterSection.jsx`](../../client/src/pages/settings/PrinterSection.jsx). Tests: [`client/test/website-printing.test.mjs`](../../client/test/website-printing.test.mjs).  
**Code (piece 5, the WhatsApp Report):** the link and the saved photos in [`client/src/pages/incoming/whatsAppShare.js`](../../client/src/pages/incoming/whatsAppShare.js) (`whatsAppLink`, `serverPhotosOf`, `photoFileName`, `savePhotosToComputer`), the two buttons in [`SivDetail.jsx`](../../client/src/pages/incoming/SivDetail.jsx). Tests: [`client/test/website-whatsapp-report.test.mjs`](../../client/test/website-whatsapp-report.test.mjs).  
**Code (decision 15):** the website's refusals in [`client/src/offline/sync.js`](../../client/src/offline/sync.js) (`runSync`, `isFirstSetup`) and in the order store [`client/src/offline/receiptHistory.js`](../../client/src/offline/receiptHistory.js) (`putReceipt`, `putOrderSnapshot`, `getReceipt`); the start in [`client/src/offline/index.js`](../../client/src/offline/index.js), which starts no order poller; the two order screens' one-line errors in [`client/src/pages/orders/OrdersPage.jsx`](../../client/src/pages/orders/OrdersPage.jsx) and [`client/src/pages/orders/OrderDetailPage.jsx`](../../client/src/pages/orders/OrderDetailPage.jsx); the same line for every other screen's failed read in [`InventoryPage.jsx`](../../client/src/pages/inventory/InventoryPage.jsx), [`CustomersPage.jsx`](../../client/src/pages/customers/CustomersPage.jsx) and [`CustomerDetailPanel.jsx`](../../client/src/pages/customers/CustomerDetailPanel.jsx), [`OrderCreateModal.jsx`](../../client/src/pages/orders/OrderCreateModal.jsx), [`DeliveryFormModal.jsx`](../../client/src/pages/incoming/DeliveryFormModal.jsx), [`IncomingPage.jsx`](../../client/src/pages/incoming/IncomingPage.jsx), [`ToEnterPage.jsx`](../../client/src/pages/incoming/ToEnterPage.jsx), [`ArticlesPage.jsx`](../../client/src/pages/incoming/ArticlesPage.jsx), [`TicketsPage.jsx`](../../client/src/pages/tickets/TicketsPage.jsx) and [`AuditPage.jsx`](../../client/src/pages/audit/AuditPage.jsx); the latest-read rule those screens share in [`useLatestRead.js`](../../client/src/utils/useLatestRead.js); the refresh in [`useAppRefresh.js`](../../client/src/components/layout/useAppRefresh.js). Tests: [`client/test/website-no-history.test.mjs`](../../client/test/website-no-history.test.mjs), [`client/test/website-read-failures.test.mjs`](../../client/test/website-read-failures.test.mjs).  
**Code (decision 16):** the store's guard, `WEBSITE_KEPT_KEYS` and `removeWebsiteCopies` in [`client/src/offline/nativeStore.js`](../../client/src/offline/nativeStore.js), run at the start in [`client/src/offline/index.js`](../../client/src/offline/index.js); the `website` branch of each read helper in [`catalogue.js`](../../client/src/offline/catalogue.js), [`backOfficeCache.js`](../../client/src/offline/backOfficeCache.js), [`parkedOrders.js`](../../client/src/offline/parkedOrders.js), [`priceHistory.js`](../../client/src/offline/priceHistory.js), [`articleMatches.js`](../../client/src/offline/articleMatches.js) and [`arDaily.js`](../../client/src/offline/arDaily.js); the banner that draws nothing on the website, [`OfflineBanner.jsx`](../../client/src/components/ui/OfflineBanner.jsx); the line on the Dashboard, a product's panel, a ticket, a truckload, the pair dialog in [`ArticlesPage.jsx`](../../client/src/pages/incoming/ArticlesPage.jsx), the product question in [`ArticleMatchModal.jsx`](../../client/src/pages/incoming/ArticleMatchModal.jsx) and the Audit Log's product filter; the product panel's wait in [`InventoryPage.jsx`](../../client/src/pages/inventory/InventoryPage.jsx). Tests: [`client/test/website-no-held-copies.test.mjs`](../../client/test/website-no-held-copies.test.mjs), and decision 16's part of the two decision-15 files.  
**Code (fixes after staging, 2026-12-17):** orders named by receipt number, `showsReceiptNumbers` in [`client/src/utils/orderRef.js`](../../client/src/utils/orderRef.js); the old copies cleared from the browser's storage before the store first uses it, `freeWebsiteStorage` and `detectLocalStorageBackend` in [`client/src/offline/nativeStore.js`](../../client/src/offline/nativeStore.js); the row's buttons, `arrows` on [`client/src/components/ui/ChipRow.jsx`](../../client/src/components/ui/ChipRow.jsx), set by [`InventoryPage.jsx`](../../client/src/pages/inventory/InventoryPage.jsx). Tests: [`client/test/website-names-showcase-arrows.test.mjs`](../../client/test/website-names-showcase-arrows.test.mjs).  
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
   **Piece 2** walked Dashboard, Outgoing Orders, an order and its Edit, Incoming Supplies and
   its typed SIV form, Inventory, Customers and Settings at 1440 and 1920 wide: the pages keep
   their width and centre, nothing overlaps or is cut off, so again nothing was changed.
   **Piece 4** checked the Dashboard's AR tab and Settings' AR daily reading at 1440 and
   1920 wide: the same, and nothing was changed.
2. **No new orders on the website.** "ideally the website user isn't gonna create new orders,
   but editing orders should be possible. deleting should be possible, editing and deleting
   drafts should be possible but they cannot create order on the drafted order."
   **Built in piece 1:** the website never takes a receipt letter and never issues a receipt
   number (below), and "+ New Order" is not shown.
   **Built in piece 2:** a draft opens in the same form with **Save draft** where the tablet
   has Create Order, and with Discard; it saves the draft as a draft (`PATCH`) and never
   finalizes it, and the form never starts a draft of its own. An existing order is edited
   with Save Changes as on the tablet (`PATCH` with its revision; no receipt number is asked
   for). A real order is never removed in this app, only cancelled; Cancel Order works from
   the website as on the tablet, and a draft's Discard deletes it. The server backs this up:
   `POST /orders` and `POST /orders/:id/finalize` from a website request answer
   `403 website_no_orders`, so even an old open tab cannot make an order.
3. **One sign-in per account at a time stays** (ADR 0017 #8): "thats ok-single session
   stays." Signing in on the website signs that account out of its tablet.
4. **Incoming Supplies: entering SIVs from "To enter", no photos added** — "pc user will take
   from the To enter entries, then fill up from there." **Built in piece 3** (below).
5. **Printing: the store's printer only, proven during the build** — "we only have store
   printer, so that should get proven in the process." **Built in piece 1:** the test print
   (below). **Proven 2026-12-17:** the test print worked on the store's spare printer from
   Chrome on Windows, paired over Bluetooth ("test print works seamlessly"). **Built in
   piece 5:** receipts and lists print the same way (below).
6. **Reading a To enter set on the website:** the server's reading alone fills the form, the
   photo shows beside it, and the printed-sum checks still mark what does not add up; with the
   server's reader off or stopped, the person types with the photo beside the form. **Built
   in piece 3** (below).
7. **The WhatsApp Report:** WhatsApp opens with the message typed in, and a button saves the
   SIV's photos to the computer to drag into the chat. **Built in piece 5:** an SIV's
   **Report** opens WhatsApp in a new tab with the message typed in, and **Save photos**
   beside it saves the SIV's photos from the server, one file each, named
   "SIV 0801319259 page 1 of 2.jpg" (one photo alone: "SIV 0801319259.jpg"), so they sort
   and drag in page order. Every photo is read before any is saved; one that fails saves
   none and says "Photos could not be saved."; a list that cannot be read says
   "Photos could not be read." and the message goes alone. An SIV with no photo (typed, or
   its photos removed) has no Save photos and its message goes alone, without
   "SIV attached.", as on the tablet. Chrome asks once whether the site may save several
   files.
   **The link kept is `https://wa.me/?text=…`,** after trying the forms WhatsApp offers on a
   computer (checked in a browser with no WhatsApp signed in, as the build was told not to
   sign in): `wa.me/?text=` and `api.whatsapp.com/send?text=` land on WhatsApp's "Share on
   WhatsApp" page with the message shown, and its **Open app** and **Continue to WhatsApp
   Web** both carry the text on; `web.whatsapp.com/send?text=` goes to WhatsApp Web only
   (signed out it holds the text through its sign-in page); `whatsapp://send?text=` does
   nothing on a computer without the desktop app. wa.me is the one WhatsApp documents for a
   message with no number, and the only one that reaches either the desktop app or WhatsApp
   Web. It is the link the Report already opened off the device, so that line is unchanged.
8. **The AR on the website shows only what the daily reading and the tablets read** (AR tab,
   each SIV's check). The live AR screen cannot exist on a website: a browser does not let one
   site read another site's page. **Built in piece 2:** Incoming's **Check AR** and the AR
   tab's **Read AR now** (both open the live AR) are not shown on the website. Decision 10
   adds the website's own **Read now** to the AR tab; the live AR screen stays out.
9. **The website needs a connection.** Without one it says so and saves nothing; nothing waits
   unsent in the browser (browser storage can be wiped, ADR 0007). **Built in piece 2:**
   `enqueue()` on the website sends the write at once and stores nothing — no outbox record,
   no `$ref` for later; a write that depends on another (a customer quick-made with her
   prices) resolves from the answer just received. A save that does not reach the server
   fails on the spot with **"No connection. Nothing was saved."**; one that timed out, which
   may have landed, says **"No answer from the server. Try again."**; a refusal shows the
   server's own reason. Trying again is safe: a save with no answer, or answered with a
   5xx, keeps its retry key until the server saves or refuses it (`sendNow` in
   `offline/outbox.js`, `holdWebsiteSaveKey` in `offline/intentKeys.js`), so Save pressed
   again goes under the same key and the server answers with what the first try made — one
   customer, person, price row or SIV, never two (fixed 2026-12-17: each try used to get a
   new key). The Customers panel's Add Custom Price goes the same way on the website only;
   on a tablet it is still the bare post it was. A custom price's held key is dropped once a
   different price for the same customer, product and order type is sent, so setting the
   first price again after it appends a new row rather than answering with the older one. `POST /customers`, `/personnel`
   and `/customers/:id/prices` recognise a spent key for this (`createOnce` in
   `server/src/lib/idempotency.js`), as `/products`, `/incoming` and the order routes
   already did. "Not reached" is the browser's own network failure, or the
   forwarder's `502` with `code: 'hub_unreachable'` (it could not reach the Hub's server), or
   a 502/503 with no Hub answer in it (the host answering for a stopped server). Nothing on
   the website offers what cannot happen there: no connection light or waiting count
   (`StatusLight`), no "Resume offline session", no remembered-accounts switcher, no unsent
   banner at sign-in, and nothing old shown when the line is down (decision 16).
10. **"Read now" on the website's AR tab:** the server signs in to the AR and reads on the spot
    (ADR 0021's flow, started on request; one reading at a time; the daily reading keeps
    running; a refused password stops readings as today). This changes decision 8 on that one
    point. **Built in piece 4** (below).

15. **The website has no first setup and keeps no order history.** On its first sign-in at
    the staging address the website ran the tablet's first setup and downloaded the order
    history. The owner asked whether every visit would download it again, and to "Want me
    to remove the download on the website, so it opens straight after sign-in and reads
    from the server as you go?" answered "yes."
    **Built:** after sign-in the website opens its first screen at once. It never asks for
    the history (`GET /orders/sync`), runs no order delta in the background, and writes no
    order to the browser: no snapshot (`v25.receipt.*`), no id index (`v25.orderindex.*`)
    and no sync state (`v25.sync.state`). The Outgoing list, its tabs, search and filters,
    and an order's screen and its Edit show what the server answers, page by page, so any
    order a tablet holds can be found and opened. A read that fails says its one line
    ("No connection.", or the server's own reason when it answered) where the list or
    the order would be, and shows no stored copy; a refresh that fails says the same
    line, in place of the rows or the order that were up, and the tablet's "You're
    offline" refresh message is never shown. While the line shows, no bar, count or
    pager beside it states a number of rows or pages. The parked drafts are read the same
    way and kept no more than the orders (decision 16). A re-read that fails while a form
    holds unsaved input (an order's Edit, Batch Edit Prices, an open product panel on
    Inventory) leaves the screen as it is and is read again once the form is closed. A
    browser that ran the first setup before this, finished or cut short, has what it
    stored removed at the next start, with every other copy (decision 16). Nothing is
    downloaded at a start or on a
    reconnect: the product, customer and staff lists and a customer's prices are read
    from the server by the screen that shows them, when it is opened, the draft form and
    an order's Edit included.

16. **The website keeps no copies.** Asked whether a website page whose read fails should
    show nothing old, just its line (A), or keep showing the last copy it held, marked as
    old (B), the owner answered: "for your question, just no connection."
    **Built:** nothing read from the server is written to browser storage. The store
    (`nativeStore.js`) writes, reads and lists only the kept keys below, and each read
    helper and screen reads live only. At each start the website removes every `v25.` key
    an earlier build left, straight from the browser's storage and before the store first
    uses it (`freeWebsiteStorage`). **Fixed after staging (2026-12-17):** this ran later at
    first, through the store; a browser that an earlier build's first setup had filled to
    its limit refused the store's opening check, so the store fell back to memory, nothing
    it wrote lasted past a refresh, and the clean-up emptied memory instead of the browser.
    "What's new" then showed again on every refresh. Every screen and picker reads from the server when it is
    opened; a read that fails says its one line where the data would be ("No
    connection.", the server's own reason, or "No answer from the server. Try again."),
    with no count, no "empty" wording and no tablet wording beside it. "Showing the last
    copy held" is gone: the amber offline banner draws nothing on the website. The article
    panel's product picker, the To enter review's product question and the Audit Log's
    product filter read the products themselves and say the line too.
    **What the website still writes to the browser:** the sign-in and account keys
    (`activeProfile`, `cookieAccount`, `v25.session`, `v25.lastIdentity`, `v25.accounts`);
    `v25.whatsNew.seen`; three settings made on this browser, none read from the server
    (`v25.showEverything`, `v25.dashboard.tab`, `v25.ui.customerDuplicatesSeen`); the
    browser's own id for holding a To enter set (`v25.photoSetDevice`, piece 3); and, for
    the tab only, why the account was signed out (`leyble_signed_out_reason`, session
    storage).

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
    **Fixed after staging (2026-12-17):** Inventory's category row scrolls sideways by touch,
    which a mouse cannot do ("i cannot scroll to the right for the categories in inventory,
    can we have a button left or right"). On the website it has a left and a right button
    beside it, icons only, each shown only while more of the row lies that way. The tablet's
    row is unchanged and has no buttons.

### Photos and words (piece 2)

- **No photo taking or adding on the website.** "+ New SIV" lists **Type** only (no Camera,
  no Gallery), and a truckload has no "Add papers by photo". Only the entry points changed:
  the photos a truckload already holds still show. To enter is piece 3's (below).
- **Words:** no explaining sentence on a website screen unless it is an error, and short
  labels. The printer card is the chosen printer, **Choose / Change printer**, **Test print** and its result line; Settings >
  This device reads "Receipt number: None"; Profile has no receipt-number sentence and no
  "Switch account".

### Entering SIVs from "To enter" (piece 3)

- **The list is the tablet's.** The same open sets, by the same rules: a set still arriving
  does not open, and a set another device holds can only be taken over. The website holds a
  set under this browser's own id (the id a tablet holds under), so a tablet lists it as
  open on that person's device. The browser keeps that id and nothing else of a set.
- **One reading, the server's.** A set's pages ask the server for their reading when the set
  is opened, three at a time, and never before: the website reads no set ahead. A page a
  tablet already read is answered from the reading kept, at no cost. That reading is placed
  as the page's only reading, and the review is the tablet's own code from there: the same
  cards, the same Confirm, and every check that rests on one reading.
- **What carries over from the tablet's review:** a value that was not read; every
  printed-sum check (an item's amount and discount, Sub Total, Products, Discount, the
  empties rows and their totals, Containers, the Total); pages missing; a Delivery No. of an
  unusual shape; an SIV already entered, or twice in the set; the form's own refusals; the
  truck's day; what the reader worked out, said as "Reader:"; Returns suggested from the
  handwritten RETURNS box or from the AR; and each SIV's standing against the AR.
- **What cannot exist on one reading, and is not shown:** a value the two readers read
  differently, and its two values to tap; a value settled because the sums agree with one
  reader; a number put right because the other reader read it; "matches the AR" as agreed
  between two readers (the line says "on one reading. Check it against the paper."); the
  waiting for a second reading; the summary of how the photos read. **No paper leaves a set
  without a person's say:** the website never asks the server to take out a paper already
  entered (ADR 0026 #9); it is marked, and left out.
- **No reading: an empty form, the photo beside it.** With the reader off the form is simply
  empty. Where the tablet says why its second reading stopped, the website says so in one
  line ("Not read: this month's limit for the reader is reached.", "…the reader refused the
  key.", "…the reader could not read this photo."), and a reading that did not come offers
  **Try again**.
- **Which paper a page is.** The website has no reader to tell an SIV page from a load
  manifest page. A page a tablet already read is what the tablet said. A page nobody read is
  asked for as an SIV page, as a guess the server does not keep (`guess`); a person can say
  **It is a load manifest**, or **It is an SIV** of a load manifest set aside, and that the
  server keeps (`rekind`, taken from the website only, and only for a photo no SIV or
  truckload holds). A load manifest is set aside, never entered, as on the tablet.
- **The photo** comes from the server each time it is shown (`Cache-Control: no-store` on the
  request), is held in memory only, and is as wide as its half of the screen, with zoom,
  Turn and the tablet's full-screen viewer.
- **Confirm** sends each clean SIV at once with its photos' ids, as the tablet attaches
  them, and with **no device reference**: the website has no device letter to issue one
  under, the server has always taken an SIV without one, and nothing shows or looks an SIV
  up by it (every screen names an SIV by its Delivery No.). A save that does not reach the
  server says so and saves nothing. When every paper is entered or left out the set is
  closed on the server on the spot, and leaves To enter on every device.
- **Kept in memory only.** A set being worked on lives in the page: closing the review and
  opening the set again keeps what was typed; a reload starts from the server's readings,
  and what was already entered shows as already entered.

### "Read now" on the AR tab (piece 4)

- **The tab is the tablet's,** with one bar above it on the website only: one line and one
  button. The line says when the AR was last read ("Read Thu, Dec 17, 4:37 PM"),
  **Reading…** while a reading runs, or why the last one failed. The button is **Read
  now**.
- **Read now** asks the server once (`POST /partnerkonnect/daily/read`). The server answers
  at once with the reading already running and reads in the background; the bar asks every
  two seconds until it has ended, then the tab and its badge are loaded again. A reading
  someone else started, the day's own included, shows as **Reading…** too, with the button
  off.
- **A reading that fails says why in one line:** "Not read: the AR did not answer.",
  "Not read: the AR's page was not as expected.", "Not read: the reading did not run.",
  "Not read: the reading could not be saved." A request that did not reach the server says
  "No connection." or "No answer from the server. Try again."
- **Nothing to read with: Settings in place of the button.** "No AR login saved."; after a
  refused sign-in, "The AR refused the login. Type it again in Settings." (the login is
  forgotten and readings stop, as the daily reading has always handled it); for any other
  stop, "AR readings have stopped. Type the AR login again in Settings." Where the server
  has the reading off, "AR reading is off on this server." and no button.
- **The login is typed in Settings > AR daily reading,** which shows and works on the
  website as on the tablet. Saving it while a reading is running (a Read now, the day's
  own, an earlier save's) is refused with "A reading is running." and the login stays as
  it was, so the save never makes a second sign-in beside a running one (ADR 0021's "One
  reading at a time").
- **The server's side** is ADR 0021's amendment: from a website request only, one reading
  at a time, recorded as started by Read now with who asked, never the day's own reading.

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
- **Orders by their receipt number, as on a tablet** (fixed after staging, 2026-12-17: "where's
  the actual receipt number, device number + receipt number 2c-00001?"). The website issues
  none, but it names every order by the number a tablet gave it (`2C-00001`), in lists, an
  order and its Edit, toasts, tickets and audit entries, and `#<id>` only for an old order that
  has none, exactly as a tablet does. That naming (`orderRef`) was behind the offline core's
  switch, which the website build does not set; `showsReceiptNumbers` now also reads the
  website switch, and nothing else of the offline core is turned on. Printed receipts already
  carried the receipt number on both.
- **The test print.** On the website, Settings > Printer has **Test print**: the test page the
  tablets print (`printerTestPageEscPos`), sent from Chrome or Edge to the printer's paired
  Bluetooth serial port through the browser's serial port access (Web Serial). Chrome lists a
  paired Bluetooth Serial Port Profile device in its port chooser on desktop (natively since
  Chrome 117, or as the COM port Windows makes for it), with no filters needed; Firefox and
  Safari have no Web Serial
  ([Chrome: serial](https://developer.chrome.com/docs/capabilities/serial),
  [Chrome: serial over Bluetooth](https://developer.chrome.com/blog/serial-over-bluetooth)).
  The screen says one of four things, in one short line: this browser cannot print; no
  printer chosen; sent; or the printer not answering (the browser's own words go to the
  console). Nothing fails silently.
- **Printing from the website (piece 5).** Print Receipt (order page and the review queues)
  and every list print (Inventory, Customers) send the bytes the tablet sends for the same
  receipt or list (`generateEscPos`, `listEscPos.js`) to the store's printer over the serial
  port. The browser's print window is gone from the website: no popup, no fallback to it.
  - **The printer is chosen once.** The browser remembers a port the person allowed; a print
    goes straight to it with no chooser. With none, the chooser opens on that same click and
    the print follows the pick. Settings > Printer shows whether one is chosen, with
    **Choose printer** / **Change printer** (which forgets every other remembered port, so
    the pick is the one used) and **Test print**.
  - **Copies.** "Print twice for your copy?" stays. Both copies go in one opening of the
    port, and the port is closed after every print job: the printer takes one connection at
    a time, and the tablets use the same printers.
  - **The printed mark** is set only after the bytes went, through the same path the tablet
    uses; a failed print or an empty pick marks nothing and says one short line.
  - Printing over the printer's WiFi port is not possible from a browser (below).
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
- **Keeping the last copy and showing it, marked as old, when a read fails (B).** Not
  chosen (decision 16): "just no connection." A copy is as old as the last screen that
  read it, browser storage can be wiped, and a website that needs a connection for
  everything gains little from showing yesterday's figures under a warning.
- **Keeping the tablet's first setup on the website.** Rejected (decision 15): a browser holds
  only about 5 MB for a site, far less than the order history, and a failed write there is
  ignored, so most of the history was never kept; and a website that needs a connection for
  everything has no use for a stored copy.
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
  tests pin both sides. Piece 2 holds to it too: the server's order refusals read only the
  forwarder's mark with no Bearer, which an Android request never matches, and the
  forwarder's `hub_unreachable` code is read only in the website build. Piece 4 too: the
  Read now bar is drawn only in the website build, the tablet's tab keeps its own "Read AR
  now", and the server refuses `POST /partnerkonnect/daily/read` from anything but a
  website request (`403 website_only`). Piece 5 too: printing over the serial port is taken
  only in the website build; the tablet still hands the same bytes to its printer plugin,
  and the developer preview keeps the print window. Save photos and its list of the SIV's
  photos are drawn only in the website build; the tablet's Report still hands the text and
  every photo to the WhatsApp app and reads no photos until it is tapped. Decision 16 too:
  the store's guard and every `website` read branch are off in the Android build, so a
  tablet still writes its copies, falls back to them, and shows its offline banner.
- **A Read now is a sign-in to the AR from the server,** like the daily one. It can be asked
  as often as a person presses it; no limit was built.
- **An order open on the website does not change by itself** (decision 15). The tablets
  learn of a change made elsewhere from the order delta every five seconds (ADR 0019); the
  website runs none, so its list and an open order show what the server held when they
  were read, until the page is opened or refreshed again. Saving is as safe as on a
  tablet: the server still refuses a save made against an older revision and answers with
  the current order (ADR 0019).
- **The website holds nothing it has read** (decisions 15 and 16). With the line down,
  every screen says its one line where the data would be and shows nothing old, and never
  says or implies that there is nothing. On the Audit Log each of its two lists says only
  what its own read left. A read that fails after a newer read of the same list was
  started changes nothing on screen.
- **On the website a line is priced only from prices that were read** (decision 15). In a
  draft and an order's Edit, until the customer's prices have been read, no product can be
  added. When their read fails (a customer never read is not a customer with no saved
  prices), the form says the one line where the products would be, never the standard
  price in their place. The lines already on the order keep their prices and can be changed or removed. A
  form holding a line priced from the list for another customer is not saved, and no
  price is offered to save as hers. Opening the form again reads again.
- **An SIV entered on the website has no device reference** (piece 3): typed ("+ New SIV" >
  Type) or from To enter, it is saved with none. A tablet's SIV keeps its own.
- **On the website a page with no reading is its own form.** A two-page SIV whose pages
  both have no reading opens as two empty forms: type it in one and leave the other out
  (its photo is then thrown away when the set closes, not kept with the SIV).
- **A save that got no answer may still have landed.** Confirm again and it goes under the
  same retry key, so the server answers with the SIV the first try entered and the save
  shows as done; a different SIV with that Delivery No. is still refused as already entered.
- **Signing in on the website signs that account out of its tablet** (ADR 0017 #8). The tablet
  is asked to sign in again on its next request; nothing it holds is lost.
- **A tab left open runs the code it loaded** until it is reloaded. The server lets it through
  regardless; a reload always fetches the current build.
- **The website is only as fast as the server it forwards to:** Render's free staging server
  sleeps when idle, so the first sign-in on staging after a quiet spell can time out once and
  work on the next try.
- **Paper is proven by the owner, not by the tests.** The tests and the local run reach a
  stand-in port that records the bytes; the test print on the spare printer (2026-12-17) is
  what proved the path, and the owner's receipt print on staging is the last proof of piece 5.
- **A computer printing holds the printer for the length of one job.** A tablet printing at
  that moment is refused, and so is the website while a tablet prints: it says "Printer not
  answering" and marks nothing, and printing again works once the other is done.
- **Owner's one-time steps:** connect the repository in Cloudflare, set the build, add the
  address, and put the Access gate in front of it
  ([docs/operations/website.md](../operations/website.md)). No setting is typed into Render or
  Northflank for this piece.
