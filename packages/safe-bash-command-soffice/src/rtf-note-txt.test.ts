import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import reference from "./fixtures/rtf-note-txt.json" with {type: "json"};

// The same retained parser serves command/file conversion; buffered sync has its own consumer.
for (const route of ["command", "sync", "file", "async"] as const) {
  for (const sample of reference.cases) {
    if ((route === "file" || route === "async") && !sample.name.endsWith("-pair")) continue;
    it(`keeps only RTF ${sample.name} reference labels in TXT (${route})`, async () => {
      const input = new TextEncoder().encode(sample.source), original = input.slice();
      assert.equal(createHash("sha256").update(input).digest("hex"), sample.sha256);
      const args = ["--headless", "--convert-to", "txt", "/input.rtf"];
      let bytes: Uint8Array;
      if (route === "sync" || route === "async") {
        const files = new Map([["/input.rtf", input]]);
        const result = await (route === "sync" ? runSofficeCliSync : runSofficeCli)(args, files);
        assert.equal(result.exitCode, 0, result.stderr);
        assert.deepEqual(files.get("/input.rtf"), original);
        bytes = files.get("/input.txt")!;
      } else {
        const fs = createMemoryFuseFileSystem(), scratch = new Set<unknown>();
        const filesystem = {...fs,
          async createAnonymous(...args: Parameters<NonNullable<typeof fs.createAnonymous>>) {
            const entry = await fs.createAnonymous!(...args); scratch.add(entry.fh); return entry;
          },
          async release(...args: Parameters<typeof fs.release>) {scratch.delete(args[1]); return fs.release(...args);}
        };
        let diagnostic = "";
        const sinks = {stdout: {async write() {}}, stderr: {async write(value: Uint8Array) {diagnostic += new TextDecoder().decode(value);}}};
        try {
          await writeFuseFile(fs, "/input.rtf", input);
          const result = route === "file" ? await runSofficeFileCli(args, {filesystem, ...sinks})
            : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs: filesystem,
              ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...sinks});
          assert.equal(result.exitCode, 0, diagnostic);
          assert.deepEqual(await readFuseFile(fs, "/input.rtf"), original);
          assert.equal(scratch.size, 0);
          assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.rtf", "input.txt"]);
          bytes = await readFuseFile(fs, "/input.txt");
        } finally {await fs.destroy();}
      }
      // Existing BOM and blank-line behavior is independent of note labels.
      assert.equal(new TextDecoder().decode(bytes).trim().split("\n").filter(line => line.length > 0).join("\n"), sample.text);
    });
  }
}

it("restarts RTF note numbering for each TXT input in a conversion batch", async () => {
  const files = new Map<string, Uint8Array>(reference.cases.filter(sample => sample.name.endsWith("-pair")).flatMap(sample =>
    ["first", "second"].map(copy => [`/${sample.name}-${copy}.rtf`, new TextEncoder().encode(sample.source)] as const)));
  const inputs = [...files.keys()];
  const result = await runSofficeCli(["--convert-to", "txt", ...inputs], files);
  assert.equal(result.exitCode, 0, result.stderr);
  for (const input of inputs) {
    const expected = input.includes("footnote") ? "Second reference 2." : "Second reference ii.";
    assert.ok(new TextDecoder().decode(files.get(input.slice(0, -4) + ".txt")).trim().endsWith(expected));
  }
});

for (const run of [runSofficeCli, runSofficeCliSync]) it(`keeps literal reference text without inventing an automatic label (${run.name})`, async () => {
  const files = new Map([["/input.rtf", new TextEncoder().encode(String.raw`{\rtf1 Before {\super *{\*\footnote *Hidden note.}}after.\par}`)]]);
  const result = await run(["--convert-to", "txt", "/input.rtf"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(new TextDecoder().decode(files.get("/input.txt")).trim(), "Before *after.");
});

for (const failure of ["budget", "cancel"] as const) it(`keeps RTF note TXT output atomic on ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), input = new TextEncoder().encode(reference.cases[0]!.source), previous = Uint8Array.of(1, 2, 3);
  const controller = new AbortController(), reason = new Error("cancel note TXT"), scratch = new Set<unknown>();
  const filesystem = {...fs,
    async createAnonymous(...args: Parameters<NonNullable<typeof fs.createAnonymous>>) {
      const entry = await fs.createAnonymous!(...args); scratch.add(entry.fh); return entry;
    },
    async release(...args: Parameters<typeof fs.release>) {scratch.delete(args[1]); return fs.release(...args);}
  };
  try {
    await writeFuseFile(fs, "/input.rtf", input); await writeFuseFile(fs, "/input.txt", previous);
    await assert.rejects(async () => createSofficeCommand(failure === "budget" ? {limits: {maxOutputBytes: 1}} : {}).execute({
      command: "soffice", cwd: "/", env: {}, fs: filesystem, ...createCommandArguments(["--convert-to", "txt", "/input.rtf"]),
      signal: controller.signal, stdin: toByteSource(""), stderr: {async write() {}},
      stdout: {async write() {if (failure === "cancel") controller.abort(reason);}}
    }), failure === "budget" ? {message: "Output byte limit exceeded"} : reason);
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.txt"), previous);
    assert.equal(scratch.size, 0);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.rtf", "input.txt"]);
  } finally {await fs.destroy();}
});
