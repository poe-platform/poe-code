import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument, dictGet } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import type { FuseFileSystem } from "@poe-code/safe-fs/contracts";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createQpdfCommand, runQpdfCli, runQpdfCliSync } from "./index.js";

const document = PdfDocument.create(), page = document.addPage();
document.setSubject("Original");
const contents = dictGet(page.dict, "Contents");
assert.ok(contents?.kind === "ref");
const input = document.save();
const paint = "q\n0 0 1 rg\n10 10 50 50 re f\nQ\n";
const first = new TextEncoder().encode(JSON.stringify({ qpdf: [{ jsonversion: 2 }, {
  [`obj:${contents.objectNumber} 0 R`]: { stream: { dict: {}, data: Buffer.from(paint).toString("base64") } },
  [`obj:${document.cos.infoRef!.objectNumber} 0 R`]: { value: { "/Subject": "u:First update" } }
}] }));
const last = new TextEncoder().encode(JSON.stringify({ qpdf: [{ jsonversion: 2 }, {
  [`obj:${document.cos.infoRef!.objectNumber} 0 R`]: { value: { "/Subject": "u:Second update" } }
}] }));
const keep = new Uint8Array([0, 255, 13, 10, 128]);

// Native qpdf selects only the final update, even if an earlier path is invalid.
const cases = [
  { patches: ["first.json", "last.json"], subject: "Second update", content: "" },
  { patches: ["last.json"], subject: "Second update", content: "" },
  { patches: ["last.json", "first.json"], subject: "First update", content: paint },
  { patches: ["missing.json", "last.json"], subject: "Second update", content: "" },
  { patches: ["malformed.json", "last.json"], subject: "Second update", content: "" },
  { patches: ["-", "last.json"], subject: "Second update", content: "" },
  { patches: ["first.json", "-"], subject: "Second update", content: "" },
  { patches: ["first.json", "missing.json"], subject: undefined, content: undefined },
  { patches: ["first.json", "malformed.json"], subject: undefined, content: undefined }
];

for (const route of ["retained", "async", "sync"]) for (const { patches, subject, content } of cases) {
  it(`${route}: selects the final JSON update in ${patches.join(" then ")}`, async () => {
    const originals = new Map<string, Uint8Array>([["in.pdf", input], ["first.json", first], ["last.json", last], ["malformed.json", new TextEncoder().encode("invalid JSON")]]);
    const files = new Map([...originals, ["out.pdf", keep]]);
    const args = ["in.pdf", ...patches.map(path => `--update-from-json=${path}`), "out.pdf"];
    const selected = patches.at(-1)!;
    let stdinReads = 0;
    let result;
    if (route === "retained") {
      const fs = createMemoryFuseFileSystem();
      let handles = 0, directories = 0;
      const lookedUp: string[] = [];
      const guarded = new Proxy(fs, { get(target, key) {
        if (key === "lookup") return async (...args: Parameters<FuseFileSystem["lookup"]>) => { lookedUp.push(new TextDecoder().decode(args[1])); return fs.lookup(...args); };
        if (key === "open") return async (...args: Parameters<FuseFileSystem["open"]>) => { const handle = await fs.open(...args); handles++; return handle; };
        if (key === "create") return async (...args: Parameters<NonNullable<FuseFileSystem["create"]>>) => { const entry = await fs.create!(...args); handles++; return entry; };
        if (key === "createAnonymous") return async (...args: Parameters<NonNullable<FuseFileSystem["createAnonymous"]>>) => { const entry = await fs.createAnonymous!(...args); handles++; return entry; };
        if (key === "release") return async (...args: Parameters<FuseFileSystem["release"]>) => { await fs.release(...args); handles--; };
        if (key === "opendir") return async (...args: Parameters<FuseFileSystem["opendir"]>) => { const handle = await fs.opendir(...args); directories++; return handle; };
        if (key === "releasedir") return async (...args: Parameters<FuseFileSystem["releasedir"]>) => { await fs.releasedir(...args); directories--; };
        const value = Reflect.get(target, key); return typeof value === "function" ? value.bind(target) : value;
      } });
      try {
        await mkdirFusePath(fs, "/scratch");
        for (const [name, bytes] of files) await writeFuseFile(fs, `/${name}`, bytes);
        const stderr: Uint8Array[] = [];
        const status = await createQpdfCommand().execute({ command: "qpdf", args, cwd: "/", env: { TMPDIR: "/scratch" }, fs: guarded,
          signal: new AbortController().signal, stdin: (async function* () { stdinReads++; yield last; })(),
          stdout: { async write() { assert.fail("unexpected stdout"); } }, stderr: { async write(bytes) { stderr.push(bytes.slice()); } } });
        result = { ...status, stderr: Buffer.concat(stderr).toString() };
        assert.equal(handles, 0); assert.equal(directories, 0);
        assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
        for (const name of files.keys()) files.set(name, await readFuseFile(fs, `/${name}`));
        for (const path of patches.slice(0, -1)) if (path !== selected) assert.ok(!lookedUp.includes(path), `resolved superseded ${path}`);
      } finally { await fs.destroy(); }
    } else if (route === "async") {
      result = await runQpdfCli(args, files, async () => { stdinReads++; files.set("-", last); });
    } else {
      files.set("-", last);
      result = runQpdfCliSync(args, files);
    }
    if (route !== "sync") assert.equal(stdinReads, selected === "-" ? 1 : 0);
    for (const [name, bytes] of originals) assert.deepEqual(files.get(name), bytes);
    assert.equal(result.exitCode, subject === undefined ? 2 : 0, result.stderr);
    if (subject === undefined) {
      assert.ok(result.stderr.includes(selected));
      assert.deepEqual(files.get("out.pdf"), keep);
      return;
    }
    assert.equal(result.stderr, "");
    const output = PdfDocument.load(files.get("out.pdf")!);
    assert.equal(output.pageCount, 1);
    assert.equal(output.getMetadata().subject, subject);
    assert.equal(new TextDecoder().decode(output.getPage(0).getRawContentStream()), content);
  });
}
