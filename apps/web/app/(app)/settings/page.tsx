"use client";

import { EmailAuthProvider, GoogleAuthProvider, reauthenticateWithCredential, reauthenticateWithPopup } from "firebase/auth";
import { createApiClient } from "@myai/api-client";
import { useState } from "react";
import { doc, serverTimestamp, updateDoc } from "firebase/firestore";
import { LANGUAGES, type LanguageCode } from "@myai/shared-types";
import type { ProfileUpdate } from "@myai/shared-schemas";
import { firebase } from "@/lib/firebase";
import { useAuth } from "@/lib/auth";
import { Button, Card, Notice, Spinner } from "@/components/ui";
import { ModelInfoCard } from "@/components/settings/ModelInfoCard";

export default function SettingsPage() {
  const { user, profile, signOut } = useAuth();
  const [error, setError] = useState("");

  const [confirming, setConfirming] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const enabled = process.env.NEXT_PUBLIC_USE_EMULATORS === "true" || process.env.NEXT_PUBLIC_ACCOUNT_ERASURE === "true";
  const google = user?.providerData.some(provider => provider.providerId === "google.com");

  async function erase(password: string) {
    if (!user || deleting || !enabled) return;
    setDeleting(true);
    try {
      if (google) await reauthenticateWithPopup(user, new GoogleAuthProvider());
      else if (user.email) await reauthenticateWithCredential(user, EmailAuthProvider.credential(user.email, password));
      else throw new Error("Unsupported authentication method");
      await user.getIdToken(true);
      const { receipt } = await createApiClient(firebase().functions).deleteAccount();
      window.alert(`Deletion requested. Save this receipt for support: ${receipt}. Cleanup is pending.`);
      await signOut();
    } catch {
      setError("Could not confirm the request. Check your sign-in and try again.");
      setDeleting(false);
    }
  }

  if (!user || !profile) return <Spinner label="Loading settings" />;

  async function save(data: ProfileUpdate) {
    if (!user) return;
    setError("");
    try {
      await updateDoc(doc(firebase().db, "users", user.uid), { ...data, updatedAt: serverTimestamp() });
    } catch {
      setError("Could not save that setting. Please try again.");
    }
  }

  return (
    <div className="mx-auto w-full max-w-2xl space-y-6 px-4 py-8">
      <h1 className="text-3xl font-extrabold">Settings</h1>
      {error && <Notice tone="error">{error}</Notice>}

      <Card className="space-y-3">
        <h2 className="text-lg font-bold">Language</h2>
        <p className="text-sm text-text-muted">MyAI replies in this language unless you write in another one.</p>
        <label htmlFor="language" className="sr-only">Language</label>
        <select
          id="language"
          value={profile.language}
          onChange={(e) => save({ language: e.target.value as LanguageCode })}
          className="w-full rounded-md border border-border bg-surface px-3 py-2.5 text-sm"
        >
          {(Object.keys(LANGUAGES) as LanguageCode[]).map((code) => (
            <option key={code} value={code}>{LANGUAGES[code]}</option>
          ))}
        </select>
      </Card>

      <Card className="space-y-3">
        <h2 className="text-lg font-bold">Privacy</h2>
        <label className="flex items-start gap-3">
          <input
            type="checkbox"
            className="mt-1 accent-primary"
            checked={profile.memoryEnabled}
            onChange={(e) => save({ memoryEnabled: e.target.checked })}
          />
          <span>
            <span className="block text-sm font-semibold">Let MyAI remember facts about me</span>
            <span className="block text-sm text-text-muted">
              Off by default. You will be able to see and delete everything it remembers.
            </span>
          </span>
        </label>
      </Card>

      <ModelInfoCard />

      <Card className="space-y-3">
        <h2 className="text-lg font-bold">Account</h2>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" onClick={signOut}>Sign out</Button>
          <Button variant="outline" disabled title="Coming soon">Sign out of all devices</Button>
          <Button variant="danger" disabled={!enabled || deleting} onClick={() => setConfirming(true)}>Delete account</Button>
        </div>
        {confirming && (
          <form className="space-y-3" onSubmit={event => {
            event.preventDefault();
            const data = new FormData(event.currentTarget);
            event.currentTarget.reset();
            void erase(String(data.get("password") ?? ""));
          }}>
            <p>Deleting this account permanently removes your conversations and files. Confirm your identity to continue.</p>
            {!google && <input type="password" name="password" autoComplete="current-password" required aria-label="Current password" placeholder="Current password" />}
            <Button variant="danger" type="submit" disabled={deleting}>Permanently delete my account</Button>
            <Button type="button" variant="outline" disabled={deleting} onClick={() => setConfirming(false)}>Cancel</Button>
          </form>
        )}
      </Card>
    </div>
  );
}
