import assert from "node:assert/strict";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import reference from "./fixtures/rtf-txt-paragraphs.json" with {type: "json"};

const cases = [...reference.cases, {
  name: "literal whitespace",
  source: String.raw`{\rtf1 Alpha  one\tab two\line three\par Beta  four\par}`,
  text: "Alpha  one\ttwo\nthree\nBeta  four\n"
}];

// Buffered sync and retained command conversion have distinct text renderers.
for (const route of ["sync", "command", "async", "file"] as const) {
  for (const sample of cases) {
    if ((route === "async" || route === "file") && sample.name !== "two-blanks") continue;
    it(`exports RTF ${sample.name} with one newline per paragraph (${route})`, async () => {
      const input = new TextEncoder().encode(sample.source), original = input.slice();
      const args = ["--headless", "--convert-to", "txt", "/input.rtf"];
      let output: Uint8Array;
      if (route === "sync" || route === "async") {
        const files = new Map([["/input.rtf", input]]);
        const result = await (route === "sync" ? runSofficeCliSync : runSofficeCli)(args, files);
        assert.equal(result.exitCode, 0, result.stderr);
        assert.deepEqual(files.get("/input.rtf"), original);
        output = files.get("/input.txt")!;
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
          output = await readFuseFile(fs, "/input.txt");
        } finally {await fs.destroy();}
      }
      // Decode the optional UTF-8 signature without trimming document whitespace.
      assert.equal(new TextDecoder().decode(output), sample.text);
    });
  }
}
