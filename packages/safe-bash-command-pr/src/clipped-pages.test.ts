import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createPrCommand } from "./index.js";

const cases: { name: string; input: string; args: string[]; stdout: string; files?: Record<string, string> }[] = [
  { name: "visible rows", input: "a\nb\n", args: [], stdout: "a b\n" },
  { name: "empty rows", input: "\n\n", args: [], stdout: "  \n" },
  { name: "clipped final line without LF", input: "\t\n\t", args: [], stdout: "" },
];

// Fully clipped lines retain their existing empty output, even where GNU pr stalls.
for (const [name, clipped, options] of [["tab", "\t", []], ["control", "\x01", ["-c"]]] as const) {
  cases.push(
    { name: `${name}: exhausted page`, input: `${clipped}\n${clipped}\n`, args: [...options], stdout: "" },
    { name: `${name}: several clipped pages then text`, input: `${clipped}\n`.repeat(6) + "a\nb\n", args: [...options], stdout: "a b\n" },
    { name: `${name}: visible row before clipping`, input: `a\nb\n${clipped}\n${clipped}\nc\nd\n`, args: [...options, "-l2"], stdout: "a b\nc d\n" },
    { name: `${name}: visible row after clipping`, input: `${clipped}\n${clipped}\na\nb\nc\nd\n`, args: [...options, "-l2"], stdout: "a b\nc d\n" },
    { name: `${name}: select page after clipping`, input: `${clipped}\n${clipped}\na\nb\n`, args: [...options, "+2:2"], stdout: "a b\n" },
    { name: `${name}: stop at clipped page`, input: `${clipped}\n${clipped}\na\nb\n`, args: [...options, "+1:1"], stdout: "" },
    { name: `${name}: merge clipped pages`, input: `${clipped}\n${clipped}\na\n`, args: [...options, "-m", "-", "/right"], files: { "/right": `${clipped}\n${clipped}\nb\n` }, stdout: "a b\n" },
    { name: `${name}: merge EOF then visible column`, input: `${clipped}\n`, args: [...options, "-m", "-", "/right"], files: { "/right": `${clipped}\n${clipped}\nb\n` }, stdout: "  b\n" },
  );
}
for (const fixture of cases) {
  fixture.args = [...(fixture.files ? [] : ["-2", "-a"]), "-w3", "-l1", "-t", ...fixture.args];
  for (const chunked of [false, true]) test(`pr clipped pages: ${fixture.name}, one-byte input=${chunked}`, async () => {
    const fs = createMemoryFuseFileSystem();
    try {
      for (const [path, contents] of Object.entries(fixture.files ?? {})) await writeFuseFile(fs, path, Buffer.from(contents));
      const input = Buffer.from(fixture.input);
      const values = createCommandArguments(fixture.args);
      const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
      const result = await createPrCommand({ limits: { maxWork: 1000, maxOutputBytes: 4096, maxBufferedBytes: 262144 } }).execute({
        command: "pr", args: values.args, argumentValues: values, cwd: "/", env: { LC_ALL: "C" }, fs,
        stdin: chunked ? { async *[Symbol.asyncIterator]() {
          for (let offset = 0; offset < input.length; offset++) yield input.subarray(offset, offset + 1);
        } } : toByteSource(input),
        stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
        stderr: { async write(bytes) { stderr.push(bytes.slice()); } },
        signal: new AbortController().signal,
      });
      assert.deepEqual({ exitCode: result.exitCode, stdout: Buffer.concat(stdout).toString(), stderr: Buffer.concat(stderr).toString() }, {
        exitCode: 0, stdout: fixture.stdout, stderr: "",
      });
    } finally { await fs.destroy(); }
  });
}

test("pr synchronous clipped pages terminate and retain following input", () => {
  // The synchronous evaluator has no work limit; a child watchdog catches a stalled loop.
  const child = spawnSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", `
    import assert from "node:assert/strict";
    import { evalSyncPr } from ${JSON.stringify(new URL("./index.ts", import.meta.url).href)};
    for (const fixture of ${JSON.stringify(cases)}) {
      const output = evalSyncPr(Buffer.from(fixture.input), fixture.args,
        path => fixture.files?.[path] === undefined ? undefined : Buffer.from(fixture.files[path]));
      assert.equal(output, fixture.stdout, fixture.name);
    }
  `], { encoding: "utf8", timeout: 5000 });
  assert.ifError(child.error);
  assert.equal(child.status, 0, child.stderr);
});
