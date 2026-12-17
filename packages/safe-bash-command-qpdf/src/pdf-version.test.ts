import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { PdfDocument, cosName, dictGet, dictSet } from "@poe-code/pdf-ast";
import { createCommandArguments } from "safe-bash-contracts";
import { createQpdfCommand, runQpdfCli, runQpdfCliSync } from "./index.js";

for (const path of ["buffered", "sync", "retained"]) {
  for (const [version, flags, expected, catalogVersion, secondaryVersion, secondaryCatalogVersion] of [
    ["1.3", ["--min-version=1.7"], "1.7"],
    ["1.3", ["--force-version=1.4"], "1.4"],
    ["1.7", ["--min-version=1.4"], "1.7"],
    ["1.7", ["--force-version=1.4"], "1.4"],
    ["1.3", ["--force-version=1.4", "--min-version=1.7"], "1.4"],
    ["1.3", ["--min-version=1.7", "--force-version=1.4"], "1.4"],
    ["1.3", ["--min-version=1.4", "--object-streams=generate"], "1.5"],
    ["1.3", ["--force-version=1.4", "--object-streams=generate"], "1.4"],
    ["1.3", ["--force-version=1.4", "--split-pages"], "1.4"],
    ["1.3", ["--force-version=1.4", "--pages", ".", "2,1", "--"], "1.4"],
    ["1.3", ["--min-version=2.0", "--split-pages"], "2.0"],
    ["1.3", ["--min-version=1.4", "--split-pages", "--object-streams=generate"], "1.5"],
    ["1.3", ["--force-version=1.4", "--qdf"], "1.4"],
    ["1.3", ["--min-version=2.0", "--pages", ".", "2,1", "--"], "2.0"],
    ["1.3", ["--min-version=2.0", "--object-streams=generate"], "2.0"],
    ["1.3", ["--force-version=1.4", "--encrypt", "reader", "owner", "256", "--"], "1.4"],
    ["1.3", ["--force-version=1.4", "--linearize"], "1.4"],
    ["2.0", ["--pages", ".", "2,1", "--"], "2.0"],
    ["2.0", ["--pages", ".", "2,1", "--", "--min-version=1.7"], "2.0"],
    ["2.0", ["--pages", ".", "2,1", "--", "--force-version=1.7"], "1.7"],
    ["2.0", ["--split-pages"], "2.0"],
    ["2.0", ["--split-pages", "--min-version=1.7"], "2.0"],
    ["2.0", ["--split-pages", "--force-version=1.7"], "1.7"],
    ["1.4", ["--pages", ".", "2,1", "--"], "1.4"],
    ["1.4", ["--split-pages"], "1.4"],
    ["1.4", ["--pages", ".", "2,1", "--", "--object-streams=generate"], "1.5"],
    ["1.7", ["--pages", ".", "2,1", "--"], "2.0", "2.0"],
    ["1.7", ["--split-pages"], "2.0", "2.0"],
    ["1.7", ["--pages", ".", "2,1", "--", "--force-version=1.7"], "1.7", "2.0"],
    ["1.7", ["--pages", ".", "1", "other.pdf", "1", "--"], "2.0", undefined, "2.0"],
    ["1.7", ["--collate", "--pages", ".", "1", "other.pdf", "1", "--"], "2.0", undefined, "2.0"],
    ["2.0", ["--pages", "other.pdf", "1,2", "--"], "2.0", undefined, "1.4"],
    ["1.4", ["--pages", ".", "1", "other.pdf", "1", "--"], "2.0", undefined, "1.7", "2.0"],
    ["1.4", ["--collate", "--pages", ".", "1", "other.pdf", "1", "--"], "2.0", undefined, "1.7", "2.0"],
  ] as readonly (readonly [string, readonly string[], string, string?, string?, string?])[]) {
    it(`${path}: PDF ${version}/${catalogVersion ?? "header"}/${secondaryVersion ?? "single"} with ${flags.join(" ")} writes ${expected}`, async () => {
      const doc = PdfDocument.create(); doc.setVersion(version);
      doc.addPage().drawText("First page", { x: 20, y: 30 }); doc.addPage();
      if (catalogVersion) dictSet(doc.cos.resolveDict(doc.cos.rootRef)!, "Version", cosName(catalogVersion));
      const input = doc.save(), files = new Map<string, Uint8Array>([["in.pdf", input]]);
      if (secondaryVersion) { const other = PdfDocument.create(); other.setVersion(secondaryVersion); other.addPage(); other.addPage(); if (secondaryCatalogVersion) dictSet(other.cos.resolveDict(other.cos.rootRef)!, "Version", cosName(secondaryCatalogVersion)); files.set("other.pdf", other.save()); }
      const args = ["in.pdf", ...flags, "out.pdf"];
      if (path === "retained") {
        const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch"); for (const [name, bytes] of files) await writeFuseFile(fs, `/${name}`, bytes);
        const guarded = new Proxy(fs, { get(target, key) {
          if (key === "readFile" || key === "writeFile") return () => { throw new Error("Whole-file I/O forbidden"); };
          const value = Reflect.get(target, key); return typeof value === "function" ? value.bind(target) : value;
        } });
        const carrier = createCommandArguments(args), errors: Uint8Array[] = [];
        const result = await createQpdfCommand().execute({
          command: "qpdf", args: carrier.args, argumentValues: carrier, cwd: "/", env: { TMPDIR: "/scratch" }, fs: guarded,
          signal: new AbortController().signal, stdin: (async function* () {})(),
          stdout: { async write() { assert.fail("Unexpected stdout"); } },
          stderr: { async write(bytes: Uint8Array) { errors.push(bytes); } }
        });
        assert.equal(result.exitCode, 0, Buffer.concat(errors).toString());
        assert.equal(Buffer.concat(errors).toString(), "");
        for (const entry of await readFuseDirectory(fs, "/")) if (new TextDecoder().decode(entry.name) !== "scratch") files.set(new TextDecoder().decode(entry.name), await readFuseFile(fs, `/${new TextDecoder().decode(entry.name)}`));
        assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
      } else {
        const result = await (path === "sync" ? runQpdfCliSync : runQpdfCli)(args, files);
        assert.equal(result.exitCode, 0, result.stderr); assert.equal(result.stderr, "");
      }
      const names = flags.some(flag => flag === "--split-pages") ? ["out-1.pdf", "out-2.pdf"] : ["out.pdf"];
      for (const name of names) {
        const output = files.get(name)!;
        assert.equal(Buffer.from(output).subarray(0, 8).toString(), `%PDF-${expected}`);
        const saved = PdfDocument.load(output);
        const override = dictGet(saved.cos.resolveDict(saved.cos.rootRef)!, "Version");
        assert.ok(override?.kind !== "name" || Number(override.decoded) <= Number(expected), "catalog must not override the output version");
        assert.equal(saved.getPageCount(), names.length === 1 ? 2 : 1);
        const check = await runQpdfCli([name, "--check"], files);
        assert.equal(check.exitCode, 0, check.stderr);
        if (expected === "1.4") assert.ok(!Buffer.from(output).includes(Buffer.from("/ObjStm")));
      }
      assert.deepEqual(files.get("in.pdf"), input);
    });
  }
}

for (const run of [runQpdfCli, runQpdfCliSync]) for (const option of ["--min-version", "--force-version"]) {
  for (const value of ["", "=", "=garbage", "=1", "=1.7junk", "=1.7\n", "=1.7.", "=1.7.-1", "=1.7.8junk", "=1.7.8.1", "=1.7.9007199254740992"]) {
    it(`${run.name}: rejects ${option}${JSON.stringify(value)} before reading or replacing files`, async () => {
      const original = new TextEncoder().encode("existing output");
      const files = new Map([["out.pdf", original]]);
      let readStdin = false;
      const result = await (run === runQpdfCli ? runQpdfCli(["-", `${option}${value}`, "out.pdf"], files, async () => { readStdin = true; }) : runQpdfCliSync(["-", `${option}${value}`, "out.pdf"], files));
      assert.equal(result.exitCode, 2); assert.equal(result.stdout, "");
      assert.ok(result.stderr.includes(option)); assert.equal(readStdin, false);
      assert.equal(files.get("out.pdf"), original);
    });
  }
}
