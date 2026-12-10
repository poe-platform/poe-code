import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments } from "safe-bash-contracts";
import { createQpdfCommand, runQpdfCli, runQpdfCliSync } from "./index.js";

// qpdf/qpdf 534fa9a3c02378ea4725d9361dde16bf3d3d3d32:
// qpdf/qtest/qpdf/newline-before-endstream-nl-objstm.pdf
const bytes = readFileSync(new URL("./fixtures/newline-before-endstream-nl-objstm.pdf", import.meta.url));
const ids = ["b:ff82013f9cede898ae8db2f2f177aa1d", "b:31415926535897932384626433832795"];

for (const route of ["async", "sync", "command"]) {
  for (const flags of [["--json"], ["--json=2", "--json-key=qpdf"], ["--json=2", "--json-key=qpdf", "--json-stream-data=inline"]]) {
    it(`preserves binary xref stream IDs: ${route} ${flags.join(" ")}`, async () => {
      const args = [...flags, "in.pdf"];
      let output: string;
      if (route === "command") {
        const fs = createMemoryFuseFileSystem();
        await writeFuseFile(fs, "/in.pdf", bytes);
        const carrier = createCommandArguments(args), stdout: Uint8Array[] = [];
        const result = await createQpdfCommand().execute({
          command: "qpdf", args: carrier.args, argumentValues: carrier, cwd: "/", env: {}, fs: fs,
          signal: new AbortController().signal,
          stdin: (async function* () { yield assert.fail("unexpected stdin read"); })(),
          stdout: { async write(chunk: Uint8Array) { stdout.push(chunk.slice()); } },
          stderr: { async write(chunk: Uint8Array) { assert.fail(new TextDecoder().decode(chunk)); } }
        });
        assert.equal(result.exitCode, 0);
        output = Buffer.concat(stdout).toString();
      } else {
        const result = await (route === "sync" ? runQpdfCliSync : runQpdfCli)(args, new Map([["in.pdf", bytes]]));
        assert.equal(result.exitCode, 0, result.stderr);
        output = result.stdout;
      }
      const objects = JSON.parse(output).qpdf[1];
      const stream = objects["obj:16 0 R"].stream;
      assert.deepEqual(stream.dict["/ID"], ids);
      assert.deepEqual(objects.trailer.value["/ID"], ids);
      assert.equal(objects.trailer.value["/Root"], "2 0 R");
      assert.equal(objects.trailer.value["/Size"], 17);
      if (flags.includes("--json-stream-data=inline")) {
        assert.equal(stream.dict["/Filter"], undefined);
        assert.equal(stream.dict["/Length"], undefined);
        assert.equal(Buffer.from(stream.data, "base64").length, 68);
      }
    });
  }
}
