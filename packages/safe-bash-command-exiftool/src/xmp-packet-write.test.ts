import assert from "node:assert/strict";
import { test } from "node:test";
import { editXmp, inspectXmpFile } from "./xmp.js";

const options = { signal: new AbortController().signal };
test("XMP edits preserve packet instructions and legal whitespace outside the root", () => {
  const input = new TextEncoder().encode('<?xpacket begin=""?>\n<x:xmpmeta xmlns:x="adobe:ns:meta/"><r:RDF xmlns:r="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><r:Description/></r:RDF></x:xmpmeta>\n \t<?xpacket end="w"?>');
  const output = editXmp(input, [{ name: "Producer", operation: "set", value: "Changed" }], options);
  const xml = new TextDecoder().decode(output);
  assert.ok(xml.startsWith('<?xpacket begin=""?>\n<x:xmpmeta'));
  assert.ok(xml.endsWith('\n \t<?xpacket end="w"?>'));
  assert.equal(inspectXmpFile(output, options).tags.find(tag => tag.name === "Producer")?.value, "Changed");
});
