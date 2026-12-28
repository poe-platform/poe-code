import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {createMemoryFuseFileSystem} from "@poe-code/safe-fs";
import {createCommandArguments} from "safe-bash-contracts";
import {createPdfinfoCommand, runPdfinfoCli} from "./index.js";

interface Report {status: number; stdout: string; stderr: string}
const fixtures = JSON.parse(readFileSync(new URL("../../safe-bash-rust/tests/fixtures/pdfinfo-range-parity.json", import.meta.url), "utf8")) as (Report & {name: string; pdf: string; args: string[];})[];

// Explicit-zero summary/box recordings come from native Poppler; the other
// cases preserve existing range diagnostics, empty/one-page inputs and modes.
for (const fixture of fixtures) it(`matches shared page range reports in both APIs: ${fixture.name}/${fixture.args.join(" ")}`, async () => {
  const bytes = Buffer.from(fixture.pdf, "base64");
  const args = fixture.args;
  // These shared fixtures recorded the old integer-prefix acceptance.
  const expected = ["1tail", "2.5", " 2", "\uFEFF2"].includes(args[1] ?? "")
    ? [99, `Invalid ${args[0]} page number\n`, Buffer.alloc(0)]
    : [fixture.status, fixture.stderr, Buffer.from(fixture.stdout, "base64")];
  const files = new Map([["in.pdf", bytes]]);
  const buffered = await runPdfinfoCli(args, files);
  assert.deepEqual([buffered.exitCode, buffered.stderr, Buffer.from(buffered.stdout)],
    expected);
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/scratch");
  await writeFuseFile(fs, "/in.pdf", bytes);
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [], carrier = createCommandArguments(args);
  const result = await createPdfinfoCommand().execute({
    command: "pdfinfo", args: carrier.args, argumentValues: carrier, cwd: "/", env: {TMPDIR: "/scratch"}, fs:fs,
    signal: new AbortController().signal, stdin: (async function* (): AsyncGenerator<Uint8Array> {})(),
    stdout: {async write(bytes) {stdout.push(bytes.slice());}},
    stderr: {async write(bytes) {stderr.push(bytes.slice());}}
  });
  assert.deepEqual([result.exitCode, Buffer.concat(stderr).toString(), Buffer.concat(stdout)], expected);
  assert.deepEqual(await readFuseFile(fs, "/in.pdf"), new Uint8Array(bytes));
  assert.deepEqual(files.get("in.pdf"), bytes);
  assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
});
