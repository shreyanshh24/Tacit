export default function Chevron({ open = false }: { open?: boolean }) {
  return (
    <svg aria-hidden="true" className="chevron" data-open={open ? "" : undefined} width="14" height="14" viewBox="0 0 14 14" fill="none">
      <path d="m3 5 4 4 4-4" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}
