import React, { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext';
import Button from '../../components/ui/Button';
import FormField from '../../components/ui/FormField';
import { useToast } from '../../components/ui/Toast';
import AccountSwitchModal from '../../components/accounts/AccountSwitchModal';
import { isOfflineError } from '../../utils/errors';
import SettingsSection from './SettingsSection';
import { WEBSITE } from '../../config/website';

const INPUT_CLASS = `w-full h-12 px-4 border border-slate-300 rounded-lg text-base text-slate-900
  focus:outline-none focus:ring-2 focus:ring-blue-600`;

// Who is signed in, the ADR 0017 #7 account switch that used to hang off the name under
// the sidebar's brand, and (ADR 0024) changing your OWN name, email and password.
//
// Read first, edit on a tap (design standard Q13). The edit needs a connection and queues
// nothing: the server checks the current password, and only its answer changes anything
// on this tablet (AuthContext.updateProfile).
export default function ProfileSection({ website = WEBSITE }) {
  const { user, updateProfile } = useAuth();
  const navigate = useNavigate();
  const { addToast } = useToast();
  const [switcherOpen, setSwitcherOpen] = useState(false);
  const [editing, setEditing] = useState(false);

  // Deliberately NOT a logout. Signing in as a fourth person must not cost whoever is
  // holding the tablet the passwordless switch back to their own account — the login
  // screen adds the new account and makes it active on its own.
  const handleAddAccount = () => {
    setSwitcherOpen(false);
    navigate('/login');
  };

  const name = user?.full_name || user?.email || '';

  return (
    <SettingsSection id="profile">
      <div className="flex items-center gap-4">
        <span
          aria-hidden="true"
          className="flex h-14 w-14 shrink-0 items-center justify-center rounded-full bg-blue-700 text-xl font-bold text-white select-none"
        >
          {name.trim().charAt(0).toUpperCase() || '?'}
        </span>
        <div className="min-w-0">
          <p className="text-sm font-medium text-slate-500">Signed in as</p>
          <p className="truncate text-lg font-semibold text-slate-900" data-testid="settings-profile-name">{name}</p>
          {user?.email && user.email !== name && (
            <p className="truncate text-base text-slate-600" data-testid="settings-profile-email">{user.email}</p>
          )}
        </div>
      </div>

      {editing ? (
        <ProfileEditForm
          user={user}
          onCancel={() => setEditing(false)}
          onSave={async (changes) => {
            await updateProfile(changes);
            setEditing(false);
            addToast('Your account is saved.', 'success');
          }}
        />
      ) : (
        <>
          {/* The website (ADR 0027) makes no receipts and holds no other account to
              switch to: signing out and in is its way to change account. */}
          {!website && (
            <p className="mt-4 text-base text-slate-600">
              Receipts are numbered and signed with whoever is signed in here.
            </p>
          )}
          <div className="mt-4 flex flex-col gap-3 sm:flex-row">
            <Button
              variant="secondary"
              className="w-full sm:w-auto"
              onClick={() => setEditing(true)}
              data-testid="profile-edit-button"
            >
              Edit details
            </Button>
            {!website && (
              <Button
                variant="secondary"
                className="w-full sm:w-auto"
                onClick={() => setSwitcherOpen(true)}
                data-testid="account-switcher-button"
              >
                Switch account
              </Button>
            )}
          </div>
        </>
      )}

      {switcherOpen && (
        <AccountSwitchModal
          onClose={() => setSwitcherOpen(false)}
          onAddAccount={handleAddAccount}
        />
      )}
    </SettingsSection>
  );
}

// Only what actually changed is sent, so saving a new name alone never asks for the
// password, and the server is the one that decides whether the current password is needed
// and whether it is right.
export function profileChanges(user, { fullName, email, newPassword, currentPassword }) {
  const changes = {};
  if (fullName.trim() !== (user?.full_name || '')) changes.full_name = fullName;
  if (email.trim().toLowerCase() !== (user?.email || '').toLowerCase()) changes.email = email;
  if (newPassword) changes.new_password = newPassword;
  if ((changes.email !== undefined || changes.new_password !== undefined) && currentPassword) {
    changes.current_password = currentPassword;
  }
  return changes;
}

function ProfileEditForm({ user, onCancel, onSave }) {
  const [fullName, setFullName] = useState(user?.full_name || '');
  const [email, setEmail] = useState(user?.email || '');
  const [newPassword, setNewPassword] = useState('');
  const [currentPassword, setCurrentPassword] = useState('');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError('');
    const changes = profileChanges(user, { fullName, email, newPassword, currentPassword });
    if (!Object.keys(changes).length) { onCancel(); return; }
    setSaving(true);
    try {
      await onSave(changes);
    } catch (err) {
      if (isOfflineError(err)) {
        setError("You're offline. Connect to the internet to change your account. Nothing was saved.");
      } else {
        setError(err.message || 'Could not save. Please try again.');
      }
      setSaving(false);
    }
  };

  return (
    <form onSubmit={handleSubmit} noValidate className="mt-5 flex flex-col gap-5 border-t border-slate-200 pt-5" data-testid="profile-edit-form">
      <div>
        <FormField label="Name" required>
          <input
            type="text"
            name="full_name"
            value={fullName}
            onChange={(e) => setFullName(e.target.value)}
            autoComplete="name"
            aria-describedby="profile-name-note"
            className={INPUT_CLASS}
          />
        </FormField>
        {/* An order shows its seller by the account's CURRENT name (sold_by_name is a
            join, never a copy), so a rename reaches every past order too. */}
        <p id="profile-name-note" className="mt-1.5 text-sm text-slate-600">
          Past orders will show the new name.
        </p>
      </div>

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

      <FormField label="New password" hint="Leave blank to keep your password. At least 6 characters.">
        <input
          type="password"
          name="new_password"
          value={newPassword}
          onChange={(e) => setNewPassword(e.target.value)}
          autoComplete="new-password"
          className={INPUT_CLASS}
        />
      </FormField>

      <FormField label="Current password" hint="Needed only to change your email or password.">
        <input
          type="password"
          name="current_password"
          value={currentPassword}
          onChange={(e) => setCurrentPassword(e.target.value)}
          autoComplete="current-password"
          className={INPUT_CLASS}
        />
      </FormField>

      {/* Beside the buttons, not at the top: on a phone the top of this form is off the
          screen by the time Save is tapped. */}
      {error && (
        <div
          role="alert"
          data-testid="profile-edit-error"
          className="p-4 rounded-lg bg-red-50 border border-red-200 text-red-700 text-base font-medium"
        >
          {error}
        </div>
      )}

      <div className="flex flex-col-reverse gap-3 sm:flex-row sm:justify-end">
        <Button variant="secondary" className="w-full sm:w-auto" onClick={onCancel} disabled={saving}>
          Cancel
        </Button>
        <Button type="submit" className="w-full sm:w-auto" loading={saving} data-testid="profile-save-button">
          Save Changes
        </Button>
      </div>
    </form>
  );
}
