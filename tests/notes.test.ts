import test from "node:test";
import assert from "node:assert/strict";
import { alreadySaved, noteTitle } from "../lib/notes";

const note = "No personal details in logs\nDecision: never write a customer's email or phone number to the logs. Log only the user ID.\nDecided by Asha.";

test("a note is named by its first line, cut between words", () => {
  assert.equal(noteTitle(note), "No personal details in logs");
  assert.equal(noteTitle(note.split("\n")[1]), "Decision: never write a customer's email or phone number to the logs. Log only…");
  assert.equal(noteTitle("a".repeat(100)), "a".repeat(80) + "…");
  assert.equal(noteTitle("  "), "Untitled note");
});
test("sending a note again, whole or without its title, finds the first one", () => {
  const saved = [{ id: 1, content: note }];
  assert.equal(alreadySaved(saved, note)?.id, 1);
  assert.equal(alreadySaved(saved, note.slice(note.indexOf("Decision")).replace(/\n/g, "  "))?.id, 1);
  assert.equal(alreadySaved(saved, "Log only the user ID."), undefined);
  assert.equal(alreadySaved(saved, note + "\nChanged on Monday: log the order ID too."), undefined);
});
