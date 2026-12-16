import React from 'react';
import ReactDOM from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import App from './App';
import { signOutOfPortal } from './pages/incoming/partnerkonnect/portal.js';
import './index.css';

// A PartnerKonnect screen left open by the page this one replaced (a reload, the 401
// redirect to the login page) has nothing left to close it: close it, signed out.
signOutOfPortal();

// Prevent accidental value changes when the mouse wheel scrolls over a
// focused number input — blur it so the page scrolls instead.
document.addEventListener('wheel', () => {
  if (document.activeElement?.type === 'number') document.activeElement.blur();
}, { passive: true });

ReactDOM.createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <BrowserRouter>
      <App />
    </BrowserRouter>
  </React.StrictMode>
);
