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
const { corsOrigin } = require('./lib/allowedOrigins');

// Where paper photos are kept (lib/paperPhotoStore.js, ADR 0026): R2 with all four R2_*
// settings, the database with none. Some but not all of them stops the start here, with
// the names of the ones missing — never a value.
const photoStoreMode = paperPhotoStore.configure(process.env);

const app = express();

// Who may call this API from a browser: lib/allowedOrigins.js (the Android WebView, the
// website of ADR 0027, and local development).
app.use(cors({ origin: corsOrigin(process.env), credentials: true }));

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

// API-only service — the Android app and the website (ADR 0027, served by Cloudflare)
// are its clients. No page is served from here.
app.use((req, res) => res.status(404).json({
  error: 'Not found — this is the Leyble Hub API. Use the Android app or the Leyble Hub website.',
}));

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
