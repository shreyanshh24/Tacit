import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import CitationText from "../components/CitationText";

const render = (text: string) => renderToStaticMarkup(createElement(CitationText, {
  text, onOpen() {}, sources: [
    {source_id:"UPLOAD-3", content:"Old plan"},
    {source_id:"UPLOAD-4", content:"New plan"},
    {source_id:"docs/a,b.md", content:"One file"},
    {source_id:"missing", unavailable_reason:"Unverified"},
    {source_id:"same", content:"A"}, {source_id:"same", content:"B"},
  ],
}));

test("grouped citations render independent saved references in model order", () => {
  const html = render("**Current [UPLOAD-4, UPLOAD-3]** and [UPLOAD-3,UPLOAD-4].");
  assert.deepEqual([...html.matchAll(/<button(?![^>]*disabled)[^>]*>([^<]+)<\/button>/g)].map(m=>m[1]),
    ["UPLOAD-4","UPLOAD-3","UPLOAD-3","UPLOAD-4"]);
});

test("unknown, ambiguous and unavailable references stay disabled independently", () => {
  const html = render("[UPLOAD-3, missing, same, UNKNOWN]");
  assert.match(html, /<button(?![^>]*disabled)[^>]*>UPLOAD-3</);
  for (const id of ["missing","same","UNKNOWN"]) assert.match(html,new RegExp("<button[^>]*disabled[^>]*>"+id+"<"));
});

test("an exact saved filename containing a comma stays intact", () => {
  assert.match(render("[docs/a,b.md]"), /<button(?![^>]*disabled)[^>]*>docs\/a,b.md</);
});
