import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeCli, runSofficeFileCli } from "./index.js";

// One-cell LibreOffice BIFF8 export and a matching BIFF control without rich runs.
for (const fixture of ["rich-cjk.xls", "plain-biff.xls"]) {
  for (const route of ["map", "file", "command"]) {
    test(`${fixture} Unicode conversion through ${route}`, async () => {
      const input = new Uint8Array(await readFile(new URL(`./fixtures/${fixture}`, import.meta.url)));
      for (const format of ["csv", "xlsx", "html", "pdf"]) {
        const path = `/input.${format}`, sentinel = new TextEncoder().encode("existing destination");
        const files = new Map([["/input.xls", input.slice()], [path, sentinel]]);
        const fs = createMemoryFuseFileSystem();
        for (const [name, bytes] of files) await writeFuseFile(fs, name, bytes);
        let stderr = "";
        const io = { stdout: { async write() {} }, stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } } };
        const args = ["--headless", "--convert-to", format, "/input.xls"];
        const result = route === "map" ? await runSofficeCli(args, files)
          : route === "file" ? await runSofficeFileCli(args, { filesystem:fs, ...io })
          : await createSofficeCommand().execute({ command: "soffice", cwd: "/", env: {}, fs,
            ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io });
        if ("stderr" in result) stderr = result.stderr;
        const output = route === "map" ? files.get(path)! : await readFuseFile(fs, path);
        if (format === "pdf") {
          assert.equal(result.exitCode, 1);
          assert.ok(stderr.includes("font"), stderr);
          assert.deepEqual(output, sentinel);
        } else {
          assert.equal(result.exitCode, 0, stderr);
          assert.notDeepEqual(output, sentinel);
          if (format === "csv") assert.equal(new TextDecoder().decode(output), "填表日期：91 年 06 月17日\n");
        }
        assert.deepEqual(route === "map" ? files.get("/input.xls") : await readFuseFile(fs, "/input.xls"), input);
      }
    });
  }
}
