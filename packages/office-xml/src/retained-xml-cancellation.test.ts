import { afterEach, expect, it, vi } from "vitest";
import { ZipDirectoryIndex } from "@poe-code/office-package/zip";
import { createMemoryFuseFileSystem, readFuseDirectory } from "@poe-code/safe-fs/core";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { openRetainedXmlDocument, type RetainedXmlDocument } from "./retained-xml-document.js";
import { literal } from "./retained-values.js";

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it.each([false, true])("observes timer cancellation during cached admission (portable=%s)", async portable => {
  if (portable) vi.stubGlobal("setImmediate", undefined);
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const indexed = vi.spyOn(ZipDirectoryIndex.prototype, "set");
  const close = PagedStorage.prototype.close;
  let closed = 0;
  vi.spyOn(PagedStorage.prototype, "close").mockImplementation(async function (this: PagedStorage) {
    await close.call(this); closed++;
  });
  const opened = vi.spyOn(fs, "createAnonymous");
  const children = 2048;
  let sourceRetired = false;
  async function* source() {
    try { yield* literal("<r>" + "<n/>".repeat(children) + "</r>"); }
    finally { sourceRetired = true; }
  }
  let document: RetainedXmlDocument | undefined;
  const timer = setTimeout(() => controller.abort(), 0);
  try {
    await expect(openRetainedXmlDocument(source(), {
      workingStorage: { fs, directory: "/" }, signal: controller.signal
    }).then(value => { document = value; })).rejects.toMatchObject({ code: "cancelled", phase: "parse" });
    expect(controller.signal.aborted).toBe(true);
    const admitted = indexed.mock.calls.filter(([key]) => key.startsWith("node:")).length;
    expect(admitted).toBeGreaterThan(0);
    expect(admitted).toBeLessThan(children + 1);
    expect(sourceRetired).toBe(true);
    expect(closed).toBe(2);
    expect(opened).not.toHaveBeenCalled();
    expect(await readFuseDirectory(fs, "/")).toEqual([]);
  } finally { clearTimeout(timer); await document?.close(); }
});

it.each([1, 1024])("preserves markup and tree output across admission batches (%s children)", async children => {
  const fs = createMemoryFuseFileSystem();
  const immediate = vi.spyOn(globalThis, "setImmediate"), timer = vi.spyOn(globalThis, "setTimeout");
  const markup = '<r xmlns:p="urn:p">' + '<p:n a="&amp;">text<![CDATA[<raw>]]></p:n>'.repeat(children) + '</r>';
  const document = await openRetainedXmlDocument(literal(markup), { workingStorage: { fs, directory: "/" } });
  try {
    if (children === 1) {
      expect(immediate).not.toHaveBeenCalled();
      expect(timer).not.toHaveBeenCalled();
    } else expect(immediate).toHaveBeenCalled();
    expect(document.nodeCount).toBe(1 + 3 * children);
    let output = "";
    for await (const bytes of document.markup(document.root)) output += new TextDecoder().decode(bytes);
    expect(output).toBe(markup);
    let count = 0;
    for await (const child of document.children(document.root)) {
      expect(child.kind).toBe("element"); count++;
    }
    expect(count).toBe(children);
  } finally { await document.close(); }
  expect(await readFuseDirectory(fs, "/")).toEqual([]);
});
