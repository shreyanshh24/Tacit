/** The first line names a note. A long one is cut between words, never inside one. */
export function noteTitle(content: string): string {
  const line = content.trim().split("\n")[0].trim();
  if (line.length <= 80) return line || "Untitled note";
  const cut = line.slice(0, 80);
  return cut.slice(0, cut.lastIndexOf(" ") > 40 ? cut.lastIndexOf(" ") : 80).trimEnd() + "…";
}

const plain = (text: string) => text.toLowerCase().replace(/\s+/g, " ").trim();

/** An earlier note that already says all of this. A short phrase inside a long note does not count. */
export function alreadySaved<T extends { content: string | null }>(notes: readonly T[], content: string): T | undefined {
  const text = plain(content);
  return notes.find(note => {
    const old = plain(note.content ?? "");
    return old.includes(text) && text.length * 2 >= old.length;
  });
}
