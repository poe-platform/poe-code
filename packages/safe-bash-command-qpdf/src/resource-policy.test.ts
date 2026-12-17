import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PdfDocument, cosDict, cosName, cosStream, dictDelete, dictGet, dictSet } from "@poe-code/pdf-ast";
import { createCommandArguments } from "safe-bash-contracts";
import { createQpdfCommand, runQpdfCli, runQpdfCliSync } from "./index.js";

// qpdf 11.9.1 cli.rst: auto detects shared Resources/XObject dictionaries and
// inherited Resources before selecting/splitting pages; no preserves resources.
function fixture(layout: string) {
  const doc = PdfDocument.create();
  const font = doc.cos.allocateObject(cosDict({ Type: cosName("Font"), Subtype: cosName("Type1"), BaseFont: cosName("Courier") }));
  const xobjects = doc.cos.allocateObject(cosDict({}));
  const resources = doc.cos.allocateObject(cosDict({ Font: cosDict({ Unused: font }), XObject: xobjects }));
  for (let i = 0; i < 2; i++) {
    const page = doc.addPage();
    dictSet(page.dict, "Contents", doc.cos.allocateObject(cosStream(new TextEncoder().encode("q Q"))));
    dictSet(page.dict, "Resources", layout === "shared" ? resources : cosDict({ Font: cosDict({ Unused: font }), ...(layout === "xobjects" ? { XObject: xobjects } : {}) }));
    if (layout === "forms" || layout === "cycle") {
      const formResources = layout === "forms" ? resources : cosDict({});
      const form = doc.cos.allocateObject(cosStream(new TextEncoder().encode("q Q"), { dict: cosDict({ Subtype: cosName("Form"), Resources: formResources }) }));
      if (layout === "cycle") dictSet(doc.cos.resolveDict(formResources)!, "XObject", cosDict({ Self: form }));
      dictSet(page.getResourcesDict(), "XObject", cosDict({ Form: form }));
    }
    if (layout === "inherited") {
      dictSet(doc.cos.resolveDict(dictGet(page.dict, "Parent"))!, "Resources", resources);
      dictDelete(page.dict, "Resources");
    }
  }
  doc.cos.allocateObject(cosDict({ OrphanMarker: cosName("KeepMe") }));
  return doc.save();
}

for (const route of ["buffered", "sync", "retained"] as const) {
  async function run(input: Uint8Array, flags: string[]) {
    const args = ["in.pdf", ...flags, "out.pdf"], files = new Map([["in.pdf", input]]);
    if (route !== "retained") {
      const result = await (route === "sync" ? runQpdfCliSync(args, files) : runQpdfCli(args, files));
      assert.equal(result.exitCode, 0, result.stderr); assert.equal(result.stdout, ""); assert.equal(result.stderr, "");
    } else {
      const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/in.pdf", input);
      const carrier = createCommandArguments(args), errors: Uint8Array[] = [];
      const result = await createQpdfCommand().execute({ command: "qpdf", args: carrier.args, argumentValues: carrier, cwd: "/", env: { TMPDIR: "/scratch" }, fs, signal: new AbortController().signal,
        stdin: (async function* () {})(), stdout: { async write() { assert.fail("Unexpected stdout"); } }, stderr: { async write(bytes) { errors.push(bytes.slice()); } } });
      assert.equal(result.exitCode, 0, Buffer.concat(errors).toString()); assert.equal(errors.length, 0);
      for (const name of flags.includes("--split-pages") ? ["out-1.pdf", "out-2.pdf"] : ["out.pdf"]) files.set(name, await readFuseFile(fs, `/${name}`));
      assert.deepEqual(await readFuseFile(fs, "/in.pdf"), input); assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
    }
    assert.deepEqual(files.get("in.pdf"), input);
    return [...files].filter(([name]) => name !== "in.pdf").map(([, bytes]) => PdfDocument.load(bytes));
  }
  for (const layout of ["shared", "private", "inherited", "xobjects", "forms", "cycle"]) for (const operation of ["select", "split"]) for (const mode of ["default", "auto", "yes", "no", "alias"]) {
    it(`${route}: ${operation} ${layout} resources with ${mode}`, async () => {
      const flags = operation === "select" ? ["--pages", ".", "1", "--"] : ["--split-pages"];
      if (mode === "alias") flags.push("--preserve-unreferenced-resources");
      else if (mode !== "default") flags.push(`--remove-unreferenced-resources=${mode}`);
      const outputs = await run(fixture(layout), flags);
      assert.equal(outputs.length, operation === "select" ? 1 : 2);
      for (const output of outputs) {
        assert.equal(output.getPageCount(), 1);
        const fonts = output.cos.resolveDict(dictGet(output.getPage(0).getResourcesDict(), "Font"));
        assert.equal(Boolean(fonts && dictGet(fonts, "Unused")), mode === "no" || mode === "alias" || ((layout === "private" || layout === "cycle") && mode !== "yes"));
      }
    });
  }
  it(`${route}: ordinary auto rewrite keeps shared resources`, async () => {
    const [output] = await run(fixture("shared"), []);
    assert.ok(dictGet(output!.getPage(0).getResourcesDict(), "Font"));
  });
  it(`${route}: preserve unreachable objects through resource edits`, async () => {
    const [output] = await run(fixture("shared"), ["--preserve-unreferenced", "--remove-unreferenced-resources=yes", "--qdf"]);
    assert.ok([...output!.cos.objects.values()].some(({ value }) => value.kind === "dict" && dictGet(value, "OrphanMarker")));
    assert.equal(dictGet(output!.getPage(0).getResourcesDict(), "Font"), undefined);
  });
  for (const preserve of [false, true]) for (const linearize of [false, true]) it(`${route}: preserve unreachable objects=${preserve}, linearize=${linearize}`, async () => {
    const [output] = await run(fixture("private"), [...(preserve ? ["--preserve-unreferenced"] : []), ...(linearize ? ["--linearize"] : [])]);
    assert.equal([...output!.cos.objects.values()].some(({ value }) => value.kind === "dict" && dictGet(value, "OrphanMarker")), preserve && !linearize);
  });
}
