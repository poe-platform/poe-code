import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { FsError, toByteSource, type CommandContext } from "safe-bash-contracts";
import { createFindDefinitions } from "./find.js";

for (const pageSize of [1, 2]) {
for (const outcome of ["quit", "complete", "cancel", "provider", "pipe", "memory"] as const) {
  test(`find admits one metadata page at a time and releases it after ${outcome} (page size ${pageSize})`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await mkdirFusePath(fs, "/d");
    for (const name of ["a", "b", "c"]) await writeFuseFile(fs, `/d/${name}`, new Uint8Array(1));
    const stat = await statFusePath(fs, "/d/a");
    const lookup = t.mock.method(fs, "lookup");
    const forget = t.mock.method(fs, "forget");
    const releasedir = t.mock.method(fs, "releasedir");
    const controller = new AbortController();
    const reason = new Error("memory denied");
    const pages: string[][] = [];
    const reservations: { bytes: number; released: boolean }[] = [];
    let previousPage: typeof reservations[number] | undefined;
    let stdout = "", stderr = "";
    fs.statChildren = async (_parent, names) => {
      if (previousPage) assert.equal(previousPage.released, true, "retire the previous page before requesting another");
      previousPage = reservations.at(-1)!;
      assert.ok(previousPage.bytes >= names.length * 256, "admit names and stat storage before calling the provider");
      assert.equal(previousPage.released, false);
      pages.push(names.map(name => new TextDecoder().decode(name)));
      if (outcome === "provider") throw new FsError("ETIMEDOUT");
      return names.map(() => stat);
    };
    const context: CommandContext = {
      command: "find", args: ["/d", "-mindepth", "1", "-size", "1c", "-print", ...(outcome === "quit" ? ["-quit"] : [])],
      cwd: "/", env: {}, fs, stdin: toByteSource(""), signal: controller.signal,
      memoryBudget: { reserve(bytes) {
        if (outcome === "memory" && releasedir.mock.callCount()) throw reason;
        const reservation = { bytes, released: false };
        reservations.push(reservation);
        return () => { assert.equal(reservation.released, false); reservation.released = true; };
      } },
      stdout: { async write(bytes) {
        stdout += new TextDecoder().decode(bytes);
        if (outcome === "cancel") controller.abort(reason);
        if (outcome === "pipe") throw new FsError("EPIPE");
      } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    };
    // Use the traversal's page-size seam so crossing pages needs only three files.
    const command = createFindDefinitions(async () => ({ exitCode: 0 }), undefined, pageSize)[0]!;
    if (outcome === "cancel" || outcome === "memory") {
      await assert.rejects(async () => command.execute(context), error => error === reason);
    } else {
      const result = await command.execute(context);
      assert.equal(result.exitCode, outcome === "provider" ? 1 : outcome === "pipe" ? 141 : 0, stderr);
    }
    const expected = pageSize === 1 ? [["a"], ["b"], ["c"]] : [["a", "b"], ["c"]];
    assert.deepEqual(pages, outcome === "memory" ? [] : outcome === "complete" ? expected : expected.slice(0, 1));
    assert.equal(stdout, outcome === "memory" || outcome === "provider" ? "" : outcome === "complete" ? "/d/a\n/d/b\n/d/c\n" : "/d/a\n");
    assert.ok(reservations.every(reservation => reservation.released), "all admitted storage retires on exit");
    assert.equal(forget.mock.callCount(), lookup.mock.callCount(), "release filesystem references");
    assert.equal(releasedir.mock.callCount(), 1);
  });
}
}
