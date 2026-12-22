import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import reference from "./fixtures/html-note-txt.json" with {type: "json"};

// Run the recorded matrix once, with paired notes covering the other API adapters.
for (const route of ["command", "sync", "file", "async"] as const) {
  for (const sample of reference.cases) {
    if (route !== "sync" && !sample.name.endsWith("-pair")) continue;
    it(`matches recorded HTML ${sample.name} TXT (${route})`, async () => {
      const input = new TextEncoder().encode(sample.source), original = input.slice();
      assert.equal(createHash("sha256").update(input).digest("hex"), sample.sha256);
      const args = ["--headless", "--convert-to", "txt", "/input.html"];
      let bytes: Uint8Array;
      if (route === "sync" || route === "async") {
        const files = new Map([["/input.html", input]]);
        const result = await (route === "sync" ? runSofficeCliSync : runSofficeCli)(args, files);
        assert.equal(result.exitCode, 0, result.stderr);
        assert.deepEqual(files.get("/input.html"), original);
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
          await writeFuseFile(fs, "/input.html", input);
          const result = route === "file" ? await runSofficeFileCli(args, {filesystem, ...sinks})
            : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs: filesystem,
              ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...sinks});
          assert.equal(result.exitCode, 0, diagnostic);
          assert.deepEqual(await readFuseFile(fs, "/input.html"), original);
          assert.equal(scratch.size, 0);
          assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.html", "input.txt"]);
          bytes = await readFuseFile(fs, "/input.txt");
        } finally {await fs.destroy();}
      }
      // TextDecoder ignores the independent UTF-8 BOM difference.
      assert.equal(new TextDecoder().decode(bytes), sample.text);
    });
  }
}

it("keeps unmatched note-like divisions and surrounding body text in TXT", () => {
  const html = '<p>Before <a class="sdfootnoteanc" name="Memo7anc" href="#Memo7sym">1</a> after.</p>' +
    '<div id="Memo7"><p><a class="sdfootnotesym" name="Memo7sym" href="#Memo7anc">1</a>Ordinary body.</p></div>' +
    '<div id="sdfootnote42"><p>Unreferenced division.</p></div><p>Last body paragraph.</p>';
  const input = new TextEncoder().encode(html), files = new Map([["/input.htm", input]]);
  const result = runSofficeCliSync(["--convert-to", "txt", "/input.htm"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(new TextDecoder().decode(files.get("/input.txt")),
    "Before 1 after.\n1Ordinary body.\nUnreferenced division.\nLast body paragraph.\n");
  assert.deepEqual(files.get("/input.htm"), input);
});

it("keeps ordinary text and hyperlinks after a matched note section", () => {
  const sample = reference.cases.find(sample => sample.name === "footnote-plain")!;
  const input = new TextEncoder().encode(sample.source.replace("</body>",
    '<div><p>Following <a href="https://example.com">ordinary link</a>.</p></div></body>'));
  const files = new Map([["/input.html", input]]);
  const result = runSofficeCliSync(["--convert-to", "txt", "/input.html"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(new TextDecoder().decode(files.get("/input.txt")), sample.text + "Following ordinary link.\n");
  assert.deepEqual(files.get("/input.html"), input);
});

for (const failure of ["input budget", "output budget", "cancel"] as const) it(`keeps HTML note TXT output atomic on ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), input = new TextEncoder().encode(reference.cases[0]!.source), previous = Uint8Array.of(1, 2, 3);
  const controller = new AbortController(), reason = new Error("cancel note TXT"), scratch = new Set<unknown>();
  const filesystem = {...fs,
    async createAnonymous(...args: Parameters<NonNullable<typeof fs.createAnonymous>>) {
      const entry = await fs.createAnonymous!(...args); scratch.add(entry.fh); return entry;
    },
    async release(...args: Parameters<typeof fs.release>) {scratch.delete(args[1]); return fs.release(...args);}
  };
  try {
    await writeFuseFile(fs, "/input.html", input); await writeFuseFile(fs, "/input.txt", previous);
    await assert.rejects(async () => createSofficeCommand(failure === "input budget" ? {limits: {maxInputBytes: 1}}
      : failure === "output budget" ? {limits: {maxOutputBytes: 1}} : {}).execute({
      command: "soffice", cwd: "/", env: {}, fs: filesystem, ...createCommandArguments(["--convert-to", "txt", "/input.html"]),
      signal: controller.signal, stdin: toByteSource(""), stderr: {async write() {}},
      stdout: {async write() {if (failure === "cancel") controller.abort(reason);}}
    }), failure === "input budget" ? {message: "Input byte limit exceeded"}
      : failure === "output budget" ? {message: "Output byte limit exceeded"} : reason);
    assert.deepEqual(await readFuseFile(fs, "/input.html"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.txt"), previous);
    assert.equal(scratch.size, 0);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.html", "input.txt"]);
  } finally {await fs.destroy();}
});
