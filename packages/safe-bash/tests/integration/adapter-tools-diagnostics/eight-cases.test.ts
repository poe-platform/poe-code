import { accessFusePath, readFuseDirectory, readFuseFile, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import type { FuseFileSystem } from "@poe-code/safe-fs";
import { FsError, type ShellResult } from "../../../src/index.js";
import { withFixture, type AdapterName } from "../adapter-tools/fixtures.js";

const reference = JSON.parse(readFileSync(new URL("./reference.json", import.meta.url), "utf8")) as {
  missing: { status: number; stdout: string; stderr: string };
  readonly: { status: number; stdout: string; stderr: string };
};

async function snapshot(fs: FuseFileSystem, root = "/"): Promise<Record<string, string | null>> {
  const result: Record<string, string | null> = { [root]: null };
  for (const entry of (await readFuseDirectory(fs, root)).sort((left, right) => Buffer.compare(left.name, right.name))) {
    const path = `${root === "/" ? "" : root}/${new TextDecoder().decode(entry.name)}`;
    if (entry.type === "directory") Object.assign(result, await snapshot(fs, path));
    else result[path] = Buffer.from(await readFuseFile(fs, path, { maxBytes: 1024 * 1024 })).toString("hex");
  }
  return result;
}

function exactResult(result: ShellResult, vector: { status: number; stdout: string; stderr: string }): void {
  assert.equal(result.exitCode, vector.status);
  assert.deepEqual(Buffer.from(result.stdout), Buffer.from(vector.stdout));
  assert.deepEqual(Buffer.from(result.stderr), Buffer.from(vector.stderr));
}

function boundary(error: unknown, code: "ENOENT" | "EROFS", path: string) {
  assert.ok(error instanceof FsError, "actual adapter rejection must retain FsError identity");
  assert.equal(error.name, "FsError");
  assert.equal(error.code, code);
  assert.equal(error.path, path);
}

const rows: { id: string; backend: AdapterName; source: string; flag?: "w" | "a" }[] = [
  ...(["memory", "real", "s3", "webdav", "mount", "overlay"] as const).map(backend => ({
    id: `${backend}:ENOENT`, backend, source: "cat < missing.txt",
  })),
  { id: "readonly:truncate:EROFS", backend: "readonly", source: "printf 'changed' > target.txt", flag: "w" },
  { id: "readonly:append:EROFS", backend: "readonly", source: "printf 'changed' >> target.txt", flag: "a" },
];

for (const row of rows) {
  test(row.id, { timeout: 20000 }, async () => {
    const failures: string[] = [];
    const check = async (name: string, action: () => unknown | Promise<unknown>) => {
      try { await action(); }
      catch (error) { failures.push(`${name}: ${String(error)}`); }
    };
    try {
      await withFixture(row.backend, async ({ fs, exec, dispatched, lower }) => {
        const before = await snapshot(fs);
        const lowerBefore = lower ? await snapshot(lower) : undefined;
        const path = row.flag ? "/work/target.txt" : "/work/missing.txt";
        const code = row.flag ? "EROFS" : "ENOENT";
        if (!row.flag) {
          const prelude = await exec("cat missing.txt 2> error.log");
          await check("redirected command status/streams", () => exactResult(prelude, { status: 1, stdout: "", stderr: "" }));
          const afterPrelude = await snapshot(fs);
          const diagnostic = Buffer.from(afterPrelude["/work/error.log"] ?? "", "hex").toString();
          await check("redirected command diagnostic meaning/path", () => {
            const expected = row.backend === "webdav"
              ? "cat: ENOENT: WebDAV HTTP status 404, PROPFIND '/work/missing.txt'\n"
              : row.backend === "memory" ? "cat: ENOENT: no such file or directory, lookup '/work/missing.txt'\n"
              : "cat: ENOENT: no such file or directory '/work/missing.txt'\n";
            assert.equal(diagnostic, expected);
          });
          await check("only expected diagnostic file is created", () => {
            const withoutLog = { ...afterPrelude };
            delete withoutLog["/work/error.log"];
            assert.deepEqual(withoutLog, before);
            assert.ok(diagnostic.length > 0);
          });
        }
        const beforeRedirect = await snapshot(fs);
        const dispatchCount = dispatched.length;
        const observed: Record<string, unknown>[] = [];
        const caughtErrors: unknown[] = [];
        const core = fs;
        const lookup = core.lookup;
        const mutations = ["create", "write", "append", "setattr", "publish"] as const;
        const originals = new Map(mutations.map(method => [method, core[method]]));
        if (row.flag) {
          for (const method of mutations) {
            const original = core[method];
            if (original) Reflect.set(core, method, (...args: unknown[]) => {
              observed.push({ operation: method });
              return Reflect.apply(original, core, args);
            });
          }
        } else {
          core.lookup = async (parent, name, options) => {
            try { return await lookup(parent, name, options); }
            catch (error) {
              caughtErrors.push(error);
              observed.push({ operation: "lookup", name: new TextDecoder().decode(name) });
              throw error;
            }
          };
        }
        let result: ShellResult;
        try { result = await exec(row.source); }
        finally {
          core.lookup = lookup;
          for (const [method, original] of originals) if (original) Reflect.set(core, method, original);
        }
        await check("exact CLI reference", () => exactResult(result, row.flag ? reference.readonly : reference.missing));
        await check(row.flag ? "readonly admission avoids mutation APIs" : "corresponding rejecting operation", async () => {
          if (row.flag) {
            await assert.rejects(accessFusePath(fs, "/work", 2), { code: "EROFS" });
            assert.deepEqual(observed, []);
            return;
          }
          assert.equal(observed.length, 1);
          const event = observed[0]!;
          const error = caughtErrors[0];
          assert.ok(error instanceof FsError);
          assert.equal(error.code, code);
          assert.equal(event.name, "missing.txt");
          assert.equal(event.operation, "lookup");
        });
        await check("failed redirection never dispatches utility", () => assert.equal(dispatched.length, dispatchCount));
        await check("CLI namespace and bytes unchanged", async () => assert.deepEqual(await snapshot(fs), beforeRedirect));
        const operations: [string, () => Promise<unknown>][] = row.flag
          ? [[`writeFile(empty,${row.flag})`, () => writeFuseFile(fs, path, new Uint8Array(), { flag: row.flag! })],
            [row.flag === "a" ? "appendFile(changed)" : "writeFile(changed,w)", () => row.flag === "a"
              ? writeFuseFile(fs, path, Buffer.from("changed"), {flag:'a'}) : writeFuseFile(fs, path, Buffer.from("changed"), { flag: "w" })]]
          : [["access(4)", () => accessFusePath(fs, path, 4)], ["readFile", () => readFuseFile(fs, path)], ["stat", () => statFusePath(fs, path)]];
        for (const [operation, action] of operations) {
          await check(`typed boundary ${operation}`, async () => {
            await assert.rejects(action, error => { boundary(error, code, path); return true; });
          });
          await check(`no effects ${operation}`, async () => assert.deepEqual(await snapshot(fs), beforeRedirect));
        }
        if (lower) await check("lower namespace and bytes unchanged", async () => assert.deepEqual(await snapshot(lower), lowerBefore));
      });
    } catch (error) { failures.push(`fixture/execution: ${String(error)}`); }
    assert.deepEqual(failures, []);
  });
}
