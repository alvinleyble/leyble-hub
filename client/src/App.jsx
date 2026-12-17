import React, { useEffect } from 'react';
import { Routes, Route, Navigate, Outlet } from 'react-router-dom';
import { AuthProvider, useAuth } from './context/AuthContext';
import { ToastProvider } from './components/ui/Toast';
import { PrinterProvider } from './context/PrinterContext';
import AppLayout from './components/layout/AppLayout';
import Spinner from './components/ui/Spinner';
import LoginPage from './pages/LoginPage';
import SignupPage from './pages/SignupPage';
import DashboardPage from './pages/DashboardPage';
import InventoryPage from './pages/inventory/InventoryPage';
import CustomersPage from './pages/customers/CustomersPage';
import PersonnelPage from './pages/personnel/PersonnelPage';
import OrdersPage from './pages/orders/OrdersPage';
import OrderDetailPage from './pages/orders/OrderDetailPage';
import IncomingPage from './pages/incoming/IncomingPage';
import ArticlesPage from './pages/incoming/ArticlesPage';
import ToEnterPage from './pages/incoming/ToEnterPage';
import TicketsPage from './pages/tickets/TicketsPage';
import AuditPage from './pages/audit/AuditPage';
import SettingsPage from './pages/SettingsPage';
import { startOfflineCore, stopOfflineCore, useSyncGate } from './offline/index.js';
import VersionGate from './components/version/VersionGate';
import AppInfoGate from './components/version/AppInfoGate';
import FirstSetupGateScreen from './components/setup/FirstSetupGateScreen';
import EverythingRoute from './components/layout/EverythingRoute';
import { PERSONNEL_SCREEN } from './config/features';
import { WEBSITE } from './config/website';
import { WhatsNewProvider } from './whatsNew/WhatsNew';

// Layout route: guards all children behind auth check.
function ProtectedLayout({ website }) {
  const { user, loading } = useAuth();

  if (loading) {
    return (
      <div className="flex h-screen items-center justify-center bg-slate-50">
        <Spinner size="lg" />
      </div>
    );
  }

  if (!user) return <Navigate to="/login" replace />;

  return <AuthedShell website={website} />;
}

// The V1 shell for a signed-in user. ADR 0017 §5 removed the "who's using this" picker
// that used to overlay it: each person signs in with their own account, so the identity
// is settled by the time this renders.
function AuthedShell({ website }) {
  // V2.5 (D1) / ADR 0017 #2 — allocate this person's device letter once, then keep the
  // outbox draining in the background. It runs after sign-in because registration is an
  // authenticated call, and because the letter belongs to the account, not the tablet.
  useEffect(() => {
    startOfflineCore({ website });
    return stopOfflineCore;
  }, [website]);

  // ADR 0019 — the ONE time a tablet is held up by a sync: its very first (or the
  // resume of one that was interrupted), when it does not yet hold the complete order
  // history required to work offline. Every later login and reconnect is a delta and
  // never reaches this gate — see useSyncGate's own doc in offline/sync.js.
  // The website has no first setup (ADR 0027 #15): its sync never runs, so this never
  // blocks there and it opens at once.
  const sync = useSyncGate();
  if (sync.blocking) return <FirstSetupGateScreen />;

  // ADR 0025 — the "What's new" showcase opens from here, never above the sign-in screen,
  // the first-time download or the must-update screen, none of which render this.
  return (
    <WhatsNewProvider>
      <Outlet />
    </WhatsNewProvider>
  );
}

// Every page a signed-in user can reach, inside AppLayout. A function returning <Route>
// elements (not a component) so the routing tests mount exactly these routes.
export function pageRoutes() {
  return (
    <>
      <Route path="/dashboard"    element={<DashboardPage />} />
      <Route path="/orders"         element={<OrdersPage />} />
      <Route path="/orders/:id"    element={<OrderDetailPage />} />
      <Route path="/inventory"    element={<InventoryPage />} />
      <Route path="/customers/*"  element={<CustomersPage />} />
      <Route path="/incoming"     element={<IncomingPage />} />
      <Route path="/incoming/articles" element={<ArticlesPage />} />
      <Route path="/incoming/to-enter" element={<ToEnterPage />} />
      {/* Never mounted in a shipped build (config/features.js): /personnel falls to "*". */}
      {PERSONNEL_SCREEN && (
        <Route path="/personnel/*" element={<EverythingRoute><PersonnelPage /></EverythingRoute>} />
      )}
      <Route path="/tickets"      element={<EverythingRoute><TicketsPage /></EverythingRoute>} />
      <Route path="/audit"        element={<EverythingRoute><AuditPage /></EverythingRoute>} />
      <Route path="/settings"     element={<SettingsPage />} />
      <Route path="/settings/:section" element={<SettingsPage />} />
      <Route path="*"             element={<Navigate to="/dashboard" replace />} />
    </>
  );
}

// Exported for the tests that need the real sign-in and first-setup gates around a page.
// The website (ADR 0027) offers sign-in only: it has no /signup route at all, so that
// address lands where any unknown one does. New accounts are made in the Android app.
export function AppRoutes({ website = WEBSITE }) {
  return (
    <Routes>
      <Route path="/login" element={<LoginPage website={website} />} />
      {!website && <Route path="/signup" element={<SignupPage />} />}

      {/* All authenticated pages live inside ProtectedLayout */}
      <Route element={<ProtectedLayout website={website} />}>
        <Route index element={<Navigate to="/orders" replace />} />

        <Route element={<AppLayout />}>
          {pageRoutes()}
        </Route>
      </Route>
    </Routes>
  );
}

export default function App() {
  return (
    <AppInfoGate>
      <AuthProvider>
        <ToastProvider>
          <PrinterProvider>
            <VersionGate>
              <AppRoutes />
            </VersionGate>
          </PrinterProvider>
        </ToastProvider>
      </AuthProvider>
    </AppInfoGate>
  );
}
