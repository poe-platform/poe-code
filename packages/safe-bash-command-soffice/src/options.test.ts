import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, mkdirFusePath, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

for (const route of ["map", "sync", "file", "command"]) {
  test(`unknown options preserve inputs and destinations (${route})`, async () => {
    const input = new TextEncoder().encode("name,value\nexample,42\n");
    const saved = new TextEncoder().encode("existing destination");
    for (const option of ["--unsupported-qa-option", "-unsupported", "--headles", "--headless=true"]) {
      for (const position of [0, 6]) {
        const files = new Map([["/input.csv", input.slice()], ["/out/input.txt", saved.slice()]]);
        const fs = createMemoryFuseFileSystem();
        await mkdirFusePath(fs, "/out");
        for (const [path, bytes] of files) await writeFuseFile(fs, path, bytes);
        const args = ["--headless", "--convert-to", "txt", "--outdir", "/out", "/input.csv"];
        args.splice(position, 0, option);
        let stderr = "", stdout = "";
        const io = {
          stdout: { async write(bytes: Uint8Array) { stdout += new TextDecoder().decode(bytes); } },
          stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
        };
        const result = route === "map" ? await runSofficeCli(args, files)
          : route === "sync" ? runSofficeCliSync(args, files)
          : route === "file" ? await runSofficeFileCli(args, { filesystem:fs, ...io })
          : await createSofficeCommand().execute({ command: "soffice", cwd: "/", env: {}, fs,
            ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io });
        assert.equal(result.exitCode, 1, option);
        assert.equal("stderr" in result ? result.stderr : stderr, `Error in option: ${option}\n`);
        assert.equal("stdout" in result ? result.stdout : stdout, "");
        assert.deepEqual(files.get("/input.csv"), input);
        assert.deepEqual(files.get("/out/input.txt"), saved);
        assert.deepEqual(await readFuseFile(fs, "/input.csv"), input);
        assert.deepEqual(await readFuseFile(fs, "/out/input.txt"), saved);
      }
    }
  });
}

test("accepts headless compatibility flags in single and double dash forms", async () => {
  for (const dash of ["-", "--"]) {
    const args = ["headless", "invisible", "nologo", "nodefault", "nolockcheck", "norestore", "nofirststartwizard"].map(name => dash + name);
    const files = new Map([["/input.csv", new TextEncoder().encode("a,b")]]);
    const result = await runSofficeCli([...args, "--convert-to", "txt", "/input.csv"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(new TextDecoder().decode(files.get("/input.txt")), "a\tb\n");
  }
});
