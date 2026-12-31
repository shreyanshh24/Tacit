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

  function choose(value: string) {
    applyPreference(value);
    try {
      localStorage.setItem(THEME_KEY, value);
    } catch {
      // The current tab can still use the selection when storage is unavailable.
    }
    window.dispatchEvent(new Event(changeEvent));
  }

  return (
    <div role="group" aria-label="Color theme" className="theme-picker">
      {THEMES.map(({ value, label, icon }) => (
        <button key={value} type="button" aria-label={label} title={label} aria-pressed={theme === value} onClick={() => choose(value)}>
          <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none">
            <path d={icon} stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </button>
      ))}
    </div>
  );
}

const THEMES = [
  { value: "light", label: "Light", icon: "M12 16a4 4 0 1 0 0-8 4 4 0 0 0 0 8Zm0-13v2m0 14v2M3 12h2m14 0h2M5.6 5.6 7 7m10 10 1.4 1.4m0-12.8L17 7M7 17l-1.4 1.4" },
  { value: "dark", label: "Dark", icon: "M20 14.5A8.5 8.5 0 0 1 9.5 4a8.5 8.5 0 1 0 10.5 10.5Z" },
  { value: "system", label: "Match this device", icon: "M4 5h16v11H4V5Zm5 15h6m-3-4v4" },
];
