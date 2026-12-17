# The website on Cloudflare — the owner's one-time steps

The Leyble Hub website ([ADR 0027](../adr/0027-website-as-a-back-office-client.md)) is the
same app the tablets run, built for a computer and served by Cloudflare. It forwards every
`/api/*` request to the Hub's server, so it signs in with the same accounts. It offers
sign-in only, makes no new orders, and never takes or issues a receipt number of its own.

| Address | Built from | Talks to | Status |
|---|---|---|---|
| `hub-staging.leyblestore.com` | the `staging` branch | the staging server (Render) | piece 1 — set it up below |
| `hub.leyblestore.com` | the `main` branch | production (Northflank) | piece 6 — set it up under [Production](#production-hubleyblestorecom) |

Everything Cloudflare needs is in the repository (`web/`): the Worker, its settings and the
build. Nothing is typed into Render or Northflank, and the repository holds no Cloudflare
secret: Cloudflare builds it from its own link to GitHub, as it already does for
`leyblestore.com`.

Use placeholders below as written: `<your-email>` and `<second-email>` are the two email
addresses allowed through the gate.

## 1. Connect the repository and build the staging site

1. Sign in to the Cloudflare dashboard, in the account that holds `leyblestore.com`.
2. Go to **Workers & Pages** → **Create** → **Import a repository** (Workers, not Pages).
   Connect GitHub if asked and pick the `leyble-hub` repository.
3. Set the project up exactly like this:

   | Field | Value |
   |---|---|
   | Project (Worker) name | `leyble-hub-web-staging` |
   | Root directory | `web` |
   | Build command | `npm ci && npm run build` |
   | Deploy command | `npx wrangler deploy --env staging` |

   The name must be exactly `leyble-hub-web-staging`: Cloudflare checks it against `web/wrangler.jsonc`
   (`leyble-hub-web` plus `-staging`) and fails the build otherwise. No build variables are
   needed — the build script itself turns the website switch on.
4. Save and deploy. Then open the Worker's **Settings** → **Build** → **Branch control**:
   - **Production branch:** `staging`.
   - **Builds for non-production branches:** off (and leave preview builds off).
5. Wait for the first build to finish (**Deployments** shows it). A failed build shows its log
   there.

## 2. Check the address

The address is declared in `web/wrangler.jsonc`, so the first deploy adds it, with its DNS
record and certificate.

1. In the Worker, open **Settings** → **Domains & Routes**. `hub-staging.leyblestore.com` should be
   listed as a custom domain.
2. If it is not: **Add** → **Custom domain** → `hub-staging.leyblestore.com`. If Cloudflare says a DNS
   record already exists for that name, delete that record in the `leyblestore.com` DNS page
   first, then add the domain again.
3. The Worker's `workers.dev` address and preview addresses stay **off** (the settings file turns
   them off). Do not turn them on: they would be a way in that the gate below does not cover.

Do not open the address yet — set the gate first, so the site is never open without it.

## 3. Put the Cloudflare Access gate in front of it

The gate asks for an email address and sends a one-time code to it; only the approved
addresses get a code. It guards the website only; the tablets talk to the server directly and
are not affected.

1. In the dashboard, open **Zero Trust**. If it asks you to choose a team name and a plan, pick any
   team name and the **Free** plan.
2. Turn on the one-time code sign-in: **Zero Trust** → **Integrations** → **Identity providers** →
   **Add new identity provider** → **One-time PIN**. Save.
3. Make the gate: **Zero Trust** → **Access controls** → **Applications** → **Create new
   application** → **Self-hosted and private**.
   - **Application name:** `Leyble Hub website (staging)`.
   - **Add public hostname:** subdomain `hub-staging`, domain `leyblestore.com`, no path.
   - **Access policies** → create a policy:
     - Policy name: `Approved people`
     - Action: **Allow**
     - Include → **Emails**: `<your-email>`, `<second-email>`
   - **Login methods:** only **One-time PIN**; turn on **Apply instant authentication** (it goes
     straight to the code page).
   - **Session duration:** leave the default, or choose how often the code is asked again.
4. Save.

## 4. Try it

1. Open `https://hub-staging.leyblestore.com` in Chrome or Edge.
2. Cloudflare asks for an email address. Type an approved one, then the code from the email.
3. The Leyble Hub sign-in screen opens. It has no "Create an account": new accounts are made in
   the Android app. Sign in with your Hub account.
   - This signs the same account out of its tablet (one sign-in per account at a time). Sign in
     on the website with an account the tablets are not using at that moment, or expect the
     tablet to ask for a sign-in again.
   - The staging server sleeps when nobody has used it for a while. If the first sign-in says it
     could not reach the server, wait half a minute and try again.
4. The Dashboard opens at once; nothing is downloaded first. Outgoing has no "+ New Order":
   orders are made on the tablets. Orders show the receipt number a tablet gave them (such as
   `2C-00001`); an old order without one shows `#` and its number, as on a tablet.
   **What's new** shows once for each account in this browser, not again after a refresh.
   On Inventory, the buttons with arrows at either end of the category row scroll it.
5. With no connection, each page says **No connection.** and shows nothing old: the website
   keeps no copies in the browser. Only the sign-in and a few of the browser's own settings
   stay there ([ADR 0027](../adr/0027-website-as-a-back-office-client.md) decision 16).

## 5. Printing, with the store's printer

The test print worked on the spare printer from Chrome on Windows over Bluetooth
(2026-12-17). Receipts and lists now print the same way.

1. Turn the printer on and pair it with the computer: Windows **Settings** → **Bluetooth &
   devices** → **Add device** → **Bluetooth** → pick the printer. If it asks for a PIN, try
   `0000`, then `1234`.
2. In the website, open **Settings** → **Printer** → **Choose printer**.
3. Chrome or Edge shows a list of ports. Pick the printer (it may show as its own name, or as
   "Standard Serial over Bluetooth link (COM…)"; if there are two such COM ports, try the other one
   if the first fails). Then **Connect**. The card now reads **Printer: Chosen**.
4. **Test print**. The screen says one of:
   - **Sent to the printer.** — the test page should come out.
   - **No printer chosen. Nothing printed.** — the list was closed without picking.
   - **This browser cannot print. Use Chrome or Edge.**
   - **Printer not answering. Nothing printed.** — the printer is off, out of reach, or a
     tablet is printing on it. Try again. The browser's own words are in its console
     (F12 → Console), if they are ever needed.
5. Open an order → **Print Receipt**. A pending order still asks **Print twice for your
   copy?**; the receipt comes out with no print window, and the order reads printed only
   once it went. **Print List** on Inventory and Customers prints the same way.
6. To use another printer, **Settings** → **Printer** → **Change printer**.

## 6. Read now, on the AR tab

1. Open **Dashboard** → **AR**. The line above the list says when the AR was last read.
2. **Read now** has the server sign in to the AR and read it on the spot, with the AR login
   kept in **Settings** → **AR daily reading**. The line says **Reading…** until it is done,
   then the tab shows the new reading.
3. If it says **No AR login saved.** or **The AR refused the login. Type it again in
   Settings.**, type the login in **Settings** → **AR daily reading**. A refused login stops
   every reading, the daily one too, until it is typed again.
4. If it says **AR reading is off on this server.**, the server has no `AR_LOGIN_SECRET`
   set: the daily reading is off there too
   ([ADR 0021](../adr/0021-ar-daily-reading-on-the-server.md)).

## Leave these off on `leyblestore.com`

The website allows only its own scripts (its content security policy). Cloudflare features that
add scripts to pages — **Rocket Loader**, **Web Analytics** automatic setup, **Zaraz** — would be
blocked on it and should stay off for `hub-staging` and `hub`.

## Production: `hub.leyblestore.com`

Production is built from `main` and talks to the production server (Northflank). Set staging
up first; production is the same steps 1–4 with these values, but **the gate comes first**:
the first production build adds `hub.leyblestore.com` at once, so the address must already
be behind the gate. Access accepts an application for an address that does not exist yet.

1. **Step 3 first**, a second Access application (One-time PIN is already on from staging):
   - **Application name:** `Leyble Hub website`.
   - **Public hostname:** subdomain `hub`, domain `leyblestore.com`, no path.
   - The same policy: `Approved people`, **Allow**, Include → **Emails**: `<your-email>`,
     `<second-email>`.
   - **Login methods:** only **One-time PIN**, with **Apply instant authentication** on.

   Save it before importing the Worker.
2. **Step 1**, a second Worker (Import a repository again, same `leyble-hub` repository):

   | Field | Value |
   |---|---|
   | Project (Worker) name | `leyble-hub-web-production` |
   | Root directory | `web` |
   | Build command | `npm ci && npm run build` |
   | Deploy command | `npx wrangler deploy --env production` |

   Branch control: **Production branch** `main`; **builds for non-production branches** off
   (and preview builds off).
3. **Step 2**, the address: `hub.leyblestore.com` should be listed as a custom domain.
4. **Step 4**, try it at `https://hub.leyblestore.com`. The production server does not sleep,
   so the first sign-in needs no wait. Signing in here signs the same account out of its
   tablet, as on staging.
