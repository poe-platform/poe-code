import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createQpdfCommand, runQpdfCli, runQpdfCliSync } from "./index.js";

// Native qpdf results, including its fixed inspection order regardless of flag order.
const cases: { args: string[]; input?: string; stdoutBytes?: string; exitCode: number; stdout: string; stderr: string }[] = JSON.parse(readFileSync(new URL("./fixtures/combined-inspection.json", import.meta.url), "utf8"));
for (const expected of cases) for (const route of ["command", "async", "sync"]) {
  it(`${route} combines inspections: ${expected.args.join(" ")}`, async () => {
    const name = expected.input ?? "canonical.pdf";
    const input = readFileSync(new URL(`./fixtures/${name}`, import.meta.url));
    const args = [...expected.args, name];
    const files = new Map([[name, input]]);
    if (route !== "command") {
      const result = route === "async" ? await runQpdfCli(args, files) : runQpdfCliSync(args, files);
      assert.equal(result.exitCode, expected.exitCode);
      assert.equal(result.stdout, expected.stdout);
      assert.equal(result.stderr, expected.stderr);
      if (expected.stdoutBytes) assert.deepEqual(Buffer.from(result.stdoutBytes!), Buffer.from(expected.stdoutBytes, "base64"));
      return;
    }
    const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, `/${name}`, input);
    const guarded = new Proxy(fs, { get(target, key) {
      if (key === "readFile" || key === "writeFile") return () => { throw new Error("Whole-file I/O forbidden"); };
      const value = Reflect.get(target, key); return typeof value === "function" ? value.bind(target) : value;
    } });
    const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
    const result = await createQpdfCommand().execute({ command: "qpdf", args, cwd: "/", env: { TMPDIR: "/scratch" }, fs: guarded, signal: new AbortController().signal,
      stdin: (async function* (): AsyncGenerator<Uint8Array> {})(), stdout: { async write(bytes) { stdout.push(bytes.slice()); } }, stderr: { async write(bytes) { stderr.push(bytes.slice()); } } });
    assert.equal(result.exitCode, expected.exitCode);
    if (expected.stdoutBytes) assert.deepEqual(Buffer.concat(stdout), Buffer.from(expected.stdoutBytes, "base64"));
    else assert.equal(Buffer.concat(stdout).toString(), expected.stdout);
    assert.equal(Buffer.concat(stderr).toString(), expected.stderr);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, `/${name}`)), input);
    assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
  });
}

it("rejects a combined inspection exceeding its total output budget before publication", async () => {
  const input = readFileSync(new URL("./fixtures/canonical.pdf", import.meta.url));
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/in.pdf", input);
  const object = runQpdfCliSync(["--show-object=2", "in.pdf"], new Map([["in.pdf", input]]));
  let written = 0;
  await assert.rejects(async () => createQpdfCommand({ limits: { maxOutputBytes: object.stdout.length } }).execute({
    command: "qpdf", args: ["--show-npages", "--show-object=2", "in.pdf"], cwd: "/", env: { TMPDIR: "/scratch" }, fs: fs, signal: new AbortController().signal,
    stdin: (async function* (): AsyncGenerator<Uint8Array> {})(), stdout: { async write(bytes) { written += bytes.length; } }, stderr: { async write() {} },
  }), /limit/i);
  assert.equal(written, 0);
  assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
});
