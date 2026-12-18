import { mkdirFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { setup } from "./helpers.js";

for (const locale of ["C", "C.UTF-8"]) {
  for (const [options, ignore, expected] of [
    ["", "logs/drop:logs/*.log:logs/a\\:b:logs/é", ["logs/KEEP", "logs/keep"]],
    ["", "drop:*.log:a\\:b:é", ["logs/KEEP", "logs/a:b", "logs/drop", "logs/keep", "logs/run.log", "logs/é"]],
    ["shopt -s nocaseglob;", "LOGS/DROP:LOGS/*.LOG:LOGS/A\\:B:LOGS/É:LOGS/KEEP", locale === "C" ? ["logs/é"] : ["logs/*"]],
    ["shopt -s extglob;", "logs/drop:logs/@(KEEP|keep):logs/a\\:b", ["logs/run.log", "logs/é"]],
  ] as const) {
    test(`mixed GLOBIGNORE exclusions preserve paths and matching: ${locale} ${options} ${ignore}`, async () => {
      const { fs, shell } = setup({ env: { LC_ALL: locale } });
      await mkdirFusePath(fs, "/logs");
      for (const name of ["KEEP", "keep", "drop", "run.log", "a:b", "é"]) {
        await writeFuseFile(fs, `/logs/${name}`, new Uint8Array());
      }
      try {
        const result = await shell.exec(`${options} GLOBIGNORE='${ignore}'; args logs/*`);
        assert.equal(result.exitCode, 0);
        assert.equal(result.stderr, "");
        assert.deepEqual(JSON.parse(result.stdout), expected);
      } finally { await shell.dispose(); }
    });
  }
}

for (const [files, exclusions] of [[32, 128], [128, 32], [128, 128]] as const) {
  test(`literal GLOBIGNORE scans grow with files plus exclusions: ${files} + ${exclusions}`, async context => {
    const { fs, shell } = setup({ env: { LC_ALL: "C" } });
    const names = Array.from({ length: files }, (_, index) => `item${index}`);
    const ignore = Array.from({ length: exclusions }, (_, index) => `item${index + 4000}`).join(":");
    for (const name of names) await writeFuseFile(fs, `/${name}`, new Uint8Array());
    let visits = 0;
    const codePointAt = String.prototype.codePointAt;
    context.mock.method(String.prototype, "codePointAt", function(this: string, offset: number) {
      if (String(this).startsWith("item")) visits++;
      return codePointAt.call(this, offset);
    });
    try {
      const baseline = await shell.exec("GLOBIGNORE=missing; args item*");
      assert.equal(baseline.exitCode, 0);
      assert.equal(baseline.stderr, "");
      assert.deepEqual(JSON.parse(baseline.stdout), names.toSorted());
      const globVisits = visits;
      visits = 0;
      const result = await shell.exec(`GLOBIGNORE='${ignore}'; args item*`);
      assert.equal(result.exitCode, 0);
      assert.equal(result.stderr, "");
      assert.deepEqual(JSON.parse(result.stdout), names.toSorted());
      // Exclude the shared directory expansion, sorting and argument processing.
      assert.ok(visits - globVisits <= 40 * (files + exclusions), `literal matching added ${visits - globVisits} name scans`);
    } finally { await shell.dispose(); }
  });
}
