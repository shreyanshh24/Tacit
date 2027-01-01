"use client";

import Script from "next/script";
import { useEffect, useRef, useState } from "react";

interface GoogleIdentity {
  initialize(options: {
    client_id: string;
    nonce: string;
    auto_select: boolean;
    callback: (result: { credential: string }) => void;
  }): void;
  renderButton(container: HTMLElement, options: Record<string,string>): void;
}

declare global {
  interface Window {
    google?: { accounts: { id: GoogleIdentity } };
  }
}

export default function GoogleSignIn() {
  const container = useRef<HTMLDivElement>(null);
  const [ready, setReady] = useState(false);
  const [config, setConfig] = useState<{clientId: string; nonce: string}>();
  const [error, setError] = useState("");
  const [checking, setChecking] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    async function start() {
      const res = await fetch("/api/auth/google", { cache: "no-store", signal: controller.signal });
      if (!res.ok) {
        setError(res.status === 503
          ? "Google sign-in needs a web client ID. Set GOOGLE_CLIENT_ID in .env.local and restart Tacit."
          : "Could not start sign-in. Please retry.");
        return;
      }
      const data = await res.json();
      if (!controller.signal.aborted) setConfig(data);
    }
    start().catch(() => {
      if (!controller.signal.aborted) setError("Could not reach Tacit. Please retry.");
    });
    return () => controller.abort();
  }, []);

  useEffect(() => {
    if (!ready || !config || !container.current) return;
    const button = container.current;
    const id = window.google?.accounts.id;
    if (!id) return;
    id.initialize({
      client_id: config.clientId, nonce: config.nonce, auto_select: false,
      callback: async ({ credential }) => {
        setChecking(true);
        try {
          const res = await fetch("/api/auth/google", {
            method: "POST", headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ credential }),
          });
          if (!res.ok) throw new Error();
          // From the public page, go on into the app.
          const path = window.location.pathname;
          window.location.replace(path === "/about" ? "/" : path);
        } catch {
          setError("Could not verify your Google account. Retry to start a new sign-in.");
          setChecking(false);
        }
      },
    });
    // Google's medium button stays generic even when this browser remembers an account.
    id.renderButton(button, { theme: "outline", size: "medium", shape: "pill", text: "continue_with" });
    return () => button.replaceChildren();
  }, [ready, config]);

  return (
    <div className="space-y-4 text-sm">
      {config && <Script src="https://accounts.google.com/gsi/client"
        onReady={() => setReady(true)}
        onError={() => setError("Google sign-in could not load. Check your connection and retry.")} />}
      <div ref={container} hidden={checking || !!error} />
      {error ? (
        <div className="rounded-xl border border-line bg-surface p-4">
          <p role="alert" className="text-ink">{error}</p>
          <button className="mt-3 text-accent" onClick={() => window.location.reload()}>Retry</button>
        </div>
      ) : (
        <p role="status" className="text-muted">{checking ? "Verifying your account…" : ready
          ? "Choose an account in Google’s window, or select “Use another account” to switch." : "Loading sign-in…"}</p>
      )}
    </div>
  );
}
