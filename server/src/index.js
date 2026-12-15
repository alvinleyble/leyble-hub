require('dotenv').config();
const express = require('express');
const cookieParser = require('cookie-parser');
const cors = require('cors');

const { errorHandler } = require('./middleware/errorHandler');
const authRoutes = require('./routes/auth');
const productRoutes = require('./routes/products');
const customerRoutes = require('./routes/customers');
const personnelRoutes = require('./routes/personnel');
const orderRoutes = require('./routes/orders');
const stationRoutes = require('./routes/stations');
const incomingRoutes = require('./routes/incoming');
const ticketRoutes = require('./routes/tickets');
const auditRoutes = require('./routes/audit');
const dashboardRoutes = require('./routes/dashboard');
const versionRoutes = require('./routes/version');
const healthRoutes = require('./routes/health');
const partnerKonnectRoutes = require('./routes/partnerkonnect');
const paperPhotoRoutes = require('./routes/paperPhotos');
const photoSetRoutes = require('./routes/photoSets');
const paperPhotoStore = require('./lib/paperPhotoStore');

// Where paper photos are kept (lib/paperPhotoStore.js, ADR 0026): R2 with all four R2_*
// settings, the database with none. Some but not all of them stops the start here, with
// the names of the ones missing — never a value.
const photoStoreMode = paperPhotoStore.configure(process.env);

const app = express();

// Allowed origins. This is an API-only service for the Android APK; there is no
// served web client. The native Capacitor WebView fetches cross-origin to the
// Render API and sends Origin: https://localhost (androidScheme: https), so that
// origin is required. http://localhost:5173 is for local browser dev only.
// Additional dev-only origins (e.g. LAN/Tailscale IPs or alternate ports like 5174)
// can be configured via DEV_CORS_EXTRA_ORIGINS (comma-separated).
const devExtraOrigins = process.env.NODE_ENV !== 'production' && process.env.DEV_CORS_EXTRA_ORIGINS
  ? process.env.DEV_CORS_EXTRA_ORIGINS.split(',').map((s) => s.trim()).filter(Boolean)
  : [];

// Render's staging environment sets NODE_ENV=production (it deploys the same way
// production does), so DEV_CORS_EXTRA_ORIGINS above never applies there. A debug
// Android build (androidScheme: "http", used for on-device/Appium testing — see
// e2e/appium/README.md) sends Origin: http://localhost, which isn't in the
// production-shaped allow-list either. STAGING_CORS_EXTRA_ORIGINS is a separate,
// unconditional (not NODE_ENV-gated) extension point for exactly that origin —
// set ONLY on the staging Render service, never on production, so production's
// CORS surface is untouched regardless of NODE_ENV.
const stagingExtraOrigins = process.env.STAGING_CORS_EXTRA_ORIGINS
  ? process.env.STAGING_CORS_EXTRA_ORIGINS.split(',').map((s) => s.trim()).filter(Boolean)
  : [];

const allowedOrigins = [
  'http://localhost:5173',
  'http://localhost:5174',
  'https://localhost',
  'capacitor://localhost',
  'http://100.96.45.91:5173',
  ...devExtraOrigins,
  ...stagingExtraOrigins,
];
app.use(
  cors({
    origin(origin, cb) {
      // No origin = same-origin / non-browser clients (e.g. native fetch); allow.
      if (!origin || allowedOrigins.includes(origin)) return cb(null, true);
      // Outside production, also allow any :5173 origin (e.g. a LAN/Tailscale IP)
      // so `npm run dev` can be reached from another device — a tablet doing a
      // live review of the app over the network, for instance — during local dev.
      if (process.env.NODE_ENV !== 'production' && /^https?:\/\/[^/]+:5173$/.test(origin)) {
        return cb(null, true);
      }
      cb(new Error(`Origin not allowed by CORS: ${origin}`));
    },
    credentials: true,
  })
);

// 10 MB limit to accommodate Base64-encoded ID images on personnel routes
app.use(express.json({ limit: '10mb' }));
app.use(cookieParser());

app.get('/health', (req, res) => res.json({ status: 'ok' }));
app.get('/api/v1/health', (req, res) => res.json({ status: 'ok' }));
app.use('/api/v1/health', healthRoutes);

app.use('/api/v1/auth', authRoutes);
app.use('/api/v1/products', productRoutes);
app.use('/api/v1/customers', customerRoutes);
app.use('/api/v1/personnel', personnelRoutes);
app.use('/api/v1/orders', orderRoutes);
app.use('/api/v1/stations', stationRoutes);
// Photos of the supplier's papers take the photo's bytes as the body (up to 10 MB, not
// through express.json), and sit ahead of /incoming so "photos" is never read as an id.
app.use('/api/v1/incoming/photos', paperPhotoRoutes);
app.use('/api/v1/incoming/photo-sets', photoSetRoutes);
app.use('/api/v1/incoming', incomingRoutes);
app.use('/api/v1/tickets', ticketRoutes);
app.use('/api/v1/audit', auditRoutes);
app.use('/api/v1/dashboard', dashboardRoutes);
app.use('/api/v1/version', versionRoutes);
app.use('/api/v1/partnerkonnect', partnerKonnectRoutes);

// API-only service — the product ships as an Android APK. No web client is served.
app.use((req, res) => res.status(404).json({ error: 'Not found — Leyble Hub is an Android app.' }));

app.use(errorHandler);

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`Leyble Hub API running on port ${PORT}`);
  console.log(`Paper photos are kept in ${photoStoreMode === 'r2' ? 'R2' : 'the database'}`);
});

// The daily reading of the AR (lib/arDaily/, ADR 0021): quiet unless AR_LOGIN_SECRET is
// set and a login is saved.
require('./lib/arDaily/job').startDailyReading(require('./db'));

// The daily photo job (lib/paperPhotoShrink.js, ADR 0023): a paper photo is shrunk 7 days
// after it was added and removed 14 days after it; a minute after the start, then once a
// day. PAPER_PHOTO_SHRINK=off turns the whole job off, shrinking and removing both, and so
// does keeping the photos in R2 (ADR 0026): there they are kept at full size for years.
require('./lib/paperPhotoShrink').startPhotoShrink(require('./db'));

// With R2 set up, the photos still in the database are moved there in the background,
// one at a time, each checked before its database copy goes (lib/paperPhotoMove.js).
require('./lib/paperPhotoMove').startPhotoMove(require('./db'));
