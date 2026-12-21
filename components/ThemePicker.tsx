"use client";

import { useSyncExternalStore } from "react";
import { THEME_KEY } from "@/lib/theme";

const changeEvent = "tacit-theme-change";

function getPreference() {
  return document.documentElement.dataset.theme ?? "system";
}

function applyPreference(value: string | null) {
  if (value === "light" || value === "dark") document.documentElement.dataset.theme = value;
  else delete document.documentElement.dataset.theme;
}

function subscribe(onChange: () => void) {
  function syncFromStorage(event: StorageEvent) {
    if (event.key !== THEME_KEY && event.key !== null) return;
    applyPreference(event.newValue);
    onChange();
  }

  window.addEventListener(changeEvent, onChange);
  window.addEventListener("storage", syncFromStorage);
  return () => {
    window.removeEventListener(changeEvent, onChange);
    window.removeEventListener("storage", syncFromStorage);
  };
}

export default function ThemePicker() {
  const theme = useSyncExternalStore(subscribe, getPreference, () => "system");

  return (
    <select
      aria-label="Color theme"
      className="theme-picker"
      value={theme}
      onChange={(event) => {
        const value = event.target.value;
        applyPreference(value);
        try {
          localStorage.setItem(THEME_KEY, value);
        } catch {
          // The current tab can still use the selection when storage is unavailable.
        }
        window.dispatchEvent(new Event(changeEvent));
      }}
    >
      <option value="system">System</option>
      <option value="light">Light</option>
      <option value="dark">Dark</option>
    </select>
  );
}
