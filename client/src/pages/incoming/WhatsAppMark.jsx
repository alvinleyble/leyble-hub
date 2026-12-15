import React from 'react';

// The WhatsApp mark beside the Report button (grill Q14): a green speech bubble with a
// white handset. Drawn here, so the app carries no image file for it. Decorative: the
// button's own word says what it does.
export default function WhatsAppMark({ className = 'w-6 h-6' }) {
  return (
    <svg viewBox="0 0 24 24" className={className} aria-hidden="true" focusable="false" data-testid="whatsapp-mark">
      <path fill="#25D366" d="M12 1.6a10.4 10.4 0 0 0-8.9 15.8L1.6 22.4l5.2-1.4A10.4 10.4 0 1 0 12 1.6z" />
      <path
        fill="#fff"
        transform="translate(6.9 6.7) scale(0.47)"
        d="M6.62 10.79c1.44 2.83 3.76 5.14 6.59 6.59l2.2-2.2c.27-.27.67-.36 1.02-.24 1.12.37 2.33.57 3.57.57.55 0 1 .45 1 1V20c0 .55-.45 1-1 1-9.39 0-17-7.61-17-17 0-.55.45-1 1-1h3.5c.55 0 1 .45 1 1 0 1.25.2 2.45.57 3.57.11.35.03.74-.25 1.02l-2.2 2.2z"
      />
    </svg>
  );
}
