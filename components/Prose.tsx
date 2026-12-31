/** Text from a model: `code` in backticks becomes real code. */
export default function Prose({ children }: { children?: string }) {
  if (!children) return null;
  return <>{children.split(/(`[^`\n]+`)/g).map((part, i) =>
    /^`[^`\n]+`$/.test(part) ? <code key={i} className="inline-code">{part.slice(1, -1)}</code> : part)}</>;
}
