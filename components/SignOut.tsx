"use client";

import { useState } from "react";
import { useSession } from "./SessionProvider";

/** Says what is happening, because a sleeping free server can take several seconds to answer. */
export default function SignOut({ className, label = "Sign out" }: { className: string; label?: string }) {
  const { logout } = useSession();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function leave() {
    setBusy(true);
    setError("");
    // Stays busy after success, until the sign-in page replaces this one.
    try { await logout(); } catch (e) { setError((e as Error).message); setBusy(false); }
  }
  return (
    <>
      <button type="button" className={className} disabled={busy} onClick={leave}>{busy ? "Signing out…" : label}</button>
      {error && <p role="alert" className="basis-full text-sm text-danger">{error}</p>}
    </>
  );
}
