import assert from "node:assert/strict";
import { test } from "node:test";
import { streamTextHtmlStart, textHtmlMetadata } from "./text-markup.js";

for (const [raw, expected] of [
  ["D:2024", "2024-01-01T00:00:00Z"],
  ["D:20240102030405", "2024-01-02T03:04:05Z"],
  ["D:20240102030405-08'00'", "2024-01-02T03:04:05-08"],
  ["D:20240102030405+00'00'", "2024-01-02T03:04:05Z"],
  ["invalid", ""],
  ["", ""],
]) {
  test(`HTML dates match Poppler for ${raw}`, async () => {
    const metadata = (key: string) => key === "CreationDate" ? raw : undefined;
    const expectedTag = expected ? `<meta name="CreationDate" content="${expected}"/>\n` : "";
    assert.equal(textHtmlMetadata(metadata), `<title></title>\n${expectedTag}`);
    let html = "";
    for await (const chunk of streamTextHtmlStart(async function* (key) {
      // A PDF string may arrive split inside any date field.
      for (const char of metadata(key) ?? "") yield char;
    }, "pre")) html += new TextDecoder().decode(chunk);
    assert.ok(html.includes(`<title></title>\n${expectedTag}</head>`), html);
  });
}
