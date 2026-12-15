import React from 'react';
import { NavLink, useLocation } from 'react-router-dom';
import { V25_OFFLINE_CORE } from '../../config/features';
import NavIcon from './NavIcon';
import StatusLight from './StatusLight';
import { TAB_ITEMS, isCurrentPage, visibleNavItems } from './navigation';
import { useShowEverything } from '../../config/showEverything';
import { useDuplicateBubble } from './useDuplicateBubble';
import { useSignedInUser } from '../../context/AuthContext';

/**
 * The words at the top-left: "Hi, Josie!" for the signed-in account, from the name as
 * stored, or the app's name when the account has none. Never the e-mail address.
 */
export function topBarGreeting(user) {
  const name = typeof user?.full_name === 'string' ? user.full_name.trim() : '';
  return name ? `Hi, ${name}!` : 'Leyble Hub';
}

/**
 * The two rows across the top of every screen, on every screen size. The title row
 * carries a greeting for the signed-in account ("Hi, Josie!") on the left and the status light then the menu button on the
 * right; under it, the tabs (four, or five with Settings' "Show everything" on) share the full width in equal segments. Phones show
 * tab icons only (the name stays as visually hidden text, so each tab is still named
 * for a screen reader); tablets and computers add the name under or beside the icon.
 *
 * Tapping the tab of the page that is already open refreshes it instead of
 * re-navigating to it, like re-tapping Home in any social app.
 */
export default function TopTabBar({ onRefresh, onOpenMenu, menuOpen = false, duplicatesEnabled = V25_OFFLINE_CORE }) {
  const { pathname } = useLocation();
  const { showEverything } = useShowEverything();
  const greeting = topBarGreeting(useSignedInUser());
  const duplicateCount = useDuplicateBubble({
    enabled: duplicatesEnabled,
    onCustomers: pathname === '/customers' || pathname.startsWith('/customers/'),
  });

  return (
    <header className="flex shrink-0 flex-col bg-slate-900 text-slate-100">
      <div className="flex h-12 items-center justify-between gap-2 pl-4 pr-1 sm:pl-5 sm:pr-2" data-testid="app-title-row">
        <p className="min-w-0 truncate text-lg font-bold tracking-tight" title={greeting} data-testid="app-greeting">
          {greeting}
        </p>
        <div className="flex h-full shrink-0 items-center">
          <StatusLight />
          <button
            type="button"
            onClick={onOpenMenu}
            aria-label="Open menu"
            aria-expanded={menuOpen}
            aria-haspopup="dialog"
            data-testid="nav-menu-button"
            className="flex h-12 w-12 items-center justify-center rounded-lg hover:bg-slate-800
                       focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-400"
          >
            <NavIcon name="menu" />
          </button>
        </div>
      </div>

      <nav className="flex h-14 sm:h-16 lg:h-14 border-t border-slate-800" aria-label="Main navigation">
        {visibleNavItems(TAB_ITEMS, showEverything).map(({ path, label, icon }) => {
          const bubble = path === '/customers' ? duplicateCount : 0;
          return (
            <NavLink
              key={path}
              to={path}
              onClick={(e) => {
                if (onRefresh && isCurrentPage(pathname, path)) {
                  e.preventDefault();
                  onRefresh();
                }
              }}
              data-testid={`nav-link-${path.slice(1)}`}
              title={label}
              className={({ isActive }) =>
                `group relative flex flex-1 basis-0 min-w-0 flex-col lg:flex-row items-center justify-center
                 gap-0.5 lg:gap-2 px-1 transition-colors duration-100
                 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-blue-400
                 ${isActive ? 'text-white' : 'text-slate-400 hover:bg-slate-800 hover:text-white'}`
              }
            >
              {({ isActive }) => (
                <>
                  <span className="relative">
                    <NavIcon name={icon} className={`w-6 h-6 ${isActive ? 'text-blue-400' : ''}`} />
                    {bubble > 0 && (
                      <span
                        className="absolute -top-1.5 -right-2.5 flex h-5 min-w-[1.25rem] items-center justify-center
                                   rounded-full bg-red-600 px-1 text-xs font-bold leading-none text-white tabular-nums
                                   ring-2 ring-slate-900"
                        aria-hidden="true"
                        data-testid="customers-duplicate-bubble"
                      >
                        {bubble > 99 ? '99+' : bubble}
                      </span>
                    )}
                  </span>
                  <span className="sr-only sm:not-sr-only sm:truncate sm:max-w-full text-base font-medium leading-tight">
                    {label}
                  </span>
                  {bubble > 0 && (
                    <span className="sr-only"> ({bubble} possible duplicate{bubble === 1 ? "" : "s"})</span>
                  )}
                  {/* Active marker: a bar under the tab, on top of the brighter colour
                      and aria-current, so the page on screen is never told by colour alone. */}
                  <span
                    className={`absolute inset-x-2 bottom-0 h-1 rounded-t bg-blue-400 ${isActive ? '' : 'invisible'}`}
                    aria-hidden="true"
                  />
                </>
              )}
            </NavLink>
          );
        })}
      </nav>
    </header>
  );
}
