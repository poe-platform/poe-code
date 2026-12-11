import { expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem, readFuseDirectory } from "@poe-code/safe-fs/core";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { openRetainedXmlDocument } from "./retained-xml-document.js";
import { literal } from "./retained-values.js";

async function collect(source: AsyncIterable<Uint8Array>) {
  const chunks = []; for await (const bytes of source) chunks.push(bytes);
  return Buffer.concat(chunks).toString("utf8");
}

it.each(["resolve", "standalone", "standalone-local"])("keeps %s namespace reads linear as declarations grow", async mode => {
  const counts = [];
  for (const size of [40, 80]) {
    const fs = createMemoryFuseFileSystem();
    const declarations = Array.from({ length: size }, (_, i) => ` xmlns:p${i}="urn:${i}"`).join("");
    // Local declarations also exercise standalone's local-binding exclusion.
    const local = mode === "standalone-local" ? declarations : "";
    const doc = await openRetainedXmlDocument(literal(`<r${declarations}><c${local}/></r>`), { workingStorage: { fs, directory: "/" } });
    try {
      const child = (await doc.children(doc.root).next()).value!;
      const reads = vi.spyOn(PagedStorage.prototype, "read");
      try {
        if (mode !== "resolve") expect(await collect(doc.markup(child, true))).toBe(`<c${declarations}/>`);
        else for (let i = 0; i < size; i++) expect(await collect((await doc.resolveNamespace(child, () => literal(`p${i}`)))!)).toBe(`urn:${i}`);
        counts.push(reads.mock.calls.length);
      } finally { reads.mockRestore(); }
    } finally { await doc.close(); }
    expect(await readFuseDirectory(fs, "/")).toEqual([]);
  }
  expect(counts[1], `PagedStorage reads: ${counts.join(" → ")}`).toBeLessThan(counts[0]! * 2.5);
});

it("resolves scoped Unicode prefixes, decoded values, defaults and sibling restoration", async () => {
  const fs = createMemoryFuseFileSystem();
  const doc = await openRetainedXmlDocument(literal('<r xmlns="urn:root" xmlns:港="urn:old"><s xmlns="" xmlns:港="urn:new&amp;value"><c/></s><t/></r>'), { workingStorage: { fs, directory: "/", cacheBytes: 16384 } });
  try {
    const children = []; for await (const child of doc.children(doc.root)) children.push(child);
    const nested = (await doc.children(children[0]!).next()).value!;
    for (const [node, prefix, expected] of [[nested, "港", "urn:new&value"], [nested, "", ""], [children[1]!, "港", "urn:old"], [children[1]!, "", "urn:root"], [nested, "xml", "http://www.w3.org/XML/1998/namespace"]] as const)
      expect(await collect((await doc.resolveNamespace(node, () => literal(prefix)))!)).toBe(expected);
    expect(await doc.resolveNamespace(nested, () => literal("missing"))).toBeUndefined();
    expect(await collect(doc.markup(nested, true))).toBe('<c xmlns="" xmlns:港="urn:new&amp;value"/>');
  } finally { await doc.close(); }
  expect(await readFuseDirectory(fs, "/")).toEqual([]);
});
