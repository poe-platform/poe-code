import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { test } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments } from "safe-bash-contracts";
import { createPdftohtmlCommand, runPdftohtmlCli, runPdftohtmlCliSync } from "./index.js";

const copyError = "Permission Error: Copying of text from this document is not allowed.\n";
const passwordError = "Command Line Error: Incorrect password\n";
const originalOutput = new TextEncoder().encode("existing output");

for (const revision of [3, 6] as const) for (const samePassword of [false, true]) {
  const userPassword = samePassword ? "owner" : "reader";
  const doc = PdfDocument.create(); doc.addPage().drawText("Protected text", { x: 10, y: 100 });
  const input = doc.save({ encrypt: { revision, userPassword, ownerPassword: "owner", permissions: { copy: false } } });
  const cases = [
    { args: ["-upw", userPassword], error: copyError },
    { args: ["-opw", "owner"], error: "" },
    { args: ["-upw", "owner"], error: samePassword ? copyError : passwordError },
    { args: ["-opw", userPassword], error: samePassword ? "" : passwordError },
    { args: ["-upw", userPassword, "-nodrm"], error: "" },
    { args: ["-upw", "wrong", "-nodrm"], error: passwordError },
    { args: ["-opw", "wrong", "-nodrm"], error: passwordError },
    { args: ["-opw", "owner", "-upw", userPassword], error: "" },
    { args: ["-upw", userPassword, "-opw", "owner"], error: "" },
    { args: ["-opw", "wrong", "-upw", userPassword], error: copyError },
    { args: ["-opw", "wrong", "-upw", userPassword, "-nodrm"], error: "" },
    { args: [], error: passwordError }
  ];
  for (const route of ["retained", "async", "sync"]) for (const mode of ["-xml", "-noframes"]) for (const scenario of cases) {
    test(`HTML password roles R${revision}, same=${samePassword}, ${route}, ${mode}, ${scenario.args.join(" ")}`, async () => {
      const args = [...scenario.args, mode, "-i", "/input.pdf", "/output.xml"];
      let output: Uint8Array, stderr = "", stdout = "", exitCode: number;
      if (route === "retained") {
        const fs = createMemoryFuseFileSystem();
        await writeFuseFile(fs, "/input.pdf", input); await writeFuseFile(fs, "/output.xml", originalOutput);
        const carrier = createCommandArguments(args);
        const result = await createPdftohtmlCommand().execute({
          command: "pdftohtml", args: carrier.args, argumentValues: carrier, cwd: "/", env: { TMPDIR: "/scratch" }, fs: fs,
          stdin: (async function* () {})(), signal: new AbortController().signal,
          stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
        });
        exitCode = result.exitCode; output = await readFuseFile(fs, "/output.xml");
        assert.deepEqual(await readFuseFile(fs, "/input.pdf"), input);
        assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
      } else {
        const files = new Map([["/input.pdf", input.slice()], ["/output.xml", originalOutput.slice()]]);
        const result = route === "async" ? await runPdftohtmlCli(args, files) : runPdftohtmlCliSync(args, files);
        ({ exitCode, stderr, stdout } = result); output = files.get("/output.xml")!;
        assert.deepEqual(files.get("/input.pdf"), input);
      }
      assert.equal(exitCode, scenario.error ? 1 : 0, stderr);
      assert.equal(stderr, scenario.error);
      if (scenario.error) {
        assert.equal(stdout, ""); assert.deepEqual(output, originalOutput);
      } else assert.ok(new TextDecoder().decode(output).includes("Protected text"));
    });
  }
}
