import React, { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import Button from '../components/ui/Button';
import FormField from '../components/ui/FormField';
import { useToast } from '../components/ui/Toast';
import { isOfflineError } from '../utils/errors';

// ADR 0024 — making an account from the sign-in screen.
//
// Guarded by ONE store code the owner sets on the server (SIGNUP_CODE). The app never
// holds or checks the code: it sends what was typed and shows whatever the server says —
// "Sign-up is switched off.", a wrong code, a lock-out, an email already in use. The
// rules themselves (a @leyblestore.com email, 6 characters of password) live on the
// server, in lib/accountRules.js, so this form can never disagree with them.
//
// A successful sign-up signs the person in exactly as the sign-in form does, so the
// tablet remembers the account and it takes its receipt number the ordinary way.

const INPUT_CLASS = `w-full h-12 px-4 border border-slate-300 rounded-lg text-base text-slate-900
  focus:outline-none focus:ring-2 focus:ring-blue-600`;

export default function SignupPage() {
  const { signup } = useAuth();
  const navigate = useNavigate();
  const { addToast } = useToast();
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [storeCode, setStoreCode] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError('');
    setLoading(true);
    try {
      const me = await signup({
        full_name: fullName, email, password, store_code: storeCode,
      });
      addToast(`Account created. Welcome, ${me.full_name}!`, 'success');
      navigate('/dashboard', { replace: true });
    } catch (err) {
      if (isOfflineError(err)) {
        setError("You're offline. Connect to the internet to create an account.");
      } else {
        setError(err.message || 'Could not create the account. Please try again.');
      }
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen flex items-center justify-center bg-slate-100 p-6">
      <div className="w-full max-w-sm bg-white rounded-2xl shadow-lg p-8">
        <h1 className="text-2xl font-bold text-slate-900 mb-1">Create an account</h1>
        <p className="text-slate-600 text-base mb-8">
          You need the store code. Ask the owner for it.
        </p>

        <form onSubmit={handleSubmit} noValidate className="flex flex-col gap-5">
          <FormField label="Your name" required>
            <input
              type="text"
              name="full_name"
              value={fullName}
              onChange={(e) => setFullName(e.target.value)}
              autoComplete="name"
              className={INPUT_CLASS}
            />
          </FormField>

          <FormField label="Email address" required hint="Must end in @leyblestore.com.">
            <input
              type="email"
              name="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              autoComplete="email"
              inputMode="email"
              className={INPUT_CLASS}
            />
          </FormField>

          <FormField label="Password" required hint="At least 6 characters.">
            <input
              type="password"
              name="new_password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              autoComplete="new-password"
              className={INPUT_CLASS}
            />
          </FormField>

          <FormField label="Store code" required>
            <input
              type="password"
              name="store_code"
              value={storeCode}
              onChange={(e) => setStoreCode(e.target.value)}
              autoComplete="off"
              className={INPUT_CLASS}
            />
          </FormField>

          {/* Beside the button, not at the top: on a phone the top of this form is off
              the screen by the time Create account is tapped. */}
          {error && (
            <div
              role="alert"
              data-testid="signup-error"
              className="p-4 rounded-lg bg-red-50 border border-red-200 text-red-700 text-base font-medium"
            >
              {error}
            </div>
          )}

          <Button type="submit" loading={loading} className="w-full mt-2" data-testid="signup-submit">
            Create account
          </Button>
        </form>

        <div className="mt-6 pt-6 border-t border-slate-200">
          <p className="text-sm text-slate-600 mb-3">Already have an account?</p>
          <Link
            to="/login"
            data-testid="signup-back-to-login"
            className="w-full min-h-[48px] inline-flex items-center justify-center rounded-lg px-5
                       border border-slate-300 bg-white text-center text-base font-semibold
                       text-slate-800 hover:bg-slate-100 focus-visible:outline-none
                       focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-2"
          >
            Back to sign in
          </Link>
        </div>
      </div>
    </div>
  );
}
