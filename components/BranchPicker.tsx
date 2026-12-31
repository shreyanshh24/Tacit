"use client";

import { useId, useState } from "react";

/** Type to filter, or enter a branch that is not in the list. */
export default function BranchPicker({ value, onChange, branches, placeholder }: {
  value: string; onChange: (value: string) => void; branches: string[]; placeholder: string;
}) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [typed, setTyped] = useState(false);
  const [at, setAt] = useState(-1);
  // Show every branch until something is typed, so opening the list never hides the others.
  const shown = typed ? branches.filter(b => b.toLowerCase().includes(value.trim().toLowerCase())) : branches;
  function pick(branch: string) { onChange(branch); setOpen(false); setTyped(false); }
  function show() { setOpen(true); setTyped(false); setAt(-1); }
  return (
    <div className="relative" onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget)) setOpen(false); }}>
      <input className="field" role="combobox" aria-expanded={open} aria-controls={id} aria-autocomplete="list" autoComplete="off"
        aria-activedescendant={open && at >= 0 && shown[at] ? id + "-" + at : undefined}
        value={value} placeholder={placeholder} onFocus={show} onClick={() => { if (!open) show(); }}
        onChange={e => { onChange(e.target.value); setOpen(true); setTyped(true); setAt(-1); }}
        onKeyDown={e => {
          if (e.key === "Escape") setOpen(false);
          else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
            e.preventDefault(); setOpen(true);
            if (!shown.length) return;
            const next = e.key === "ArrowDown" ? (at + 1) % shown.length : (at <= 0 ? shown.length : at) - 1;
            setAt(next);
            document.getElementById(id + "-" + next)?.scrollIntoView({ block: "nearest" });
          } else if (e.key === "Enter" && open && shown[at]) { e.preventDefault(); pick(shown[at]); }
        }} />
      {open && shown.length > 0 && (
        <ul id={id} role="listbox" className="menu left-0 right-0 max-h-64 overflow-y-auto" style={{ top: "calc(100% + .4rem)" }}>
          {shown.map((branch, i) => (
            <li key={branch} id={id + "-" + i} role="option" aria-selected={branch === value} data-active={i === at ? "" : undefined}
              className="menu-item cursor-pointer" onPointerDown={e => { e.preventDefault(); pick(branch); }}>
              {branch}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
