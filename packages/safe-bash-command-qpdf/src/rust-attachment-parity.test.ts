import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {createMemoryFuseFileSystem} from "@poe-code/safe-fs";
import {createCommandArguments} from "safe-bash-contracts";
import {createQpdfCommand, runQpdfCli} from "./index.js";

const {cases} = JSON.parse(readFileSync(new URL("../../safe-bash-rust/tests/fixtures/attachment-inspection.json", import.meta.url), "utf8")) as {cases: Record<string, {pdf: string}>};
const fixtures = JSON.parse(readFileSync(new URL("../../safe-bash-rust/tests/fixtures/qpdf-attachment-parity.json", import.meta.url), "utf8")) as {name: string; flags: string; status: number; stdout: string; stderr: string}[];

for (const fixture of fixtures) it(`preserves both JavaScript attachment routes: ${fixture.name}/${fixture.flags}`, async () => {
  const bytes = Buffer.from(cases[fixture.name]!.pdf, "base64");
  const args = ["in.pdf", ...fixture.flags.split(" ")];
  // The historical JavaScript capture predates native empty-tree listing parity.
  const emptyTree = fixture.name === "empty" || fixture.name === "empty-names";
  const expected = [fixture.status,
    emptyTree ? fixture.stderr.replace("in.pdf has no embedded files\n", "") : fixture.stderr,
    emptyTree && fixture.flags === "--list-attachments" ? Buffer.alloc(0) : Buffer.from(fixture.stdout, "base64")];
  const buffered = await runQpdfCli(args, new Map([["in.pdf", bytes]]));
  assert.deepEqual([buffered.exitCode, buffered.stderr, Buffer.from(buffered.stdoutBytes ?? buffered.stdout)], expected);
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/scratch");
  await writeFuseFile(fs, "/in.pdf", bytes);
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [], carrier = createCommandArguments(args);
  const result = await createQpdfCommand().execute({
    command: "qpdf", args: carrier.args, argumentValues: carrier, cwd: "/", env: {TMPDIR: "/scratch"}, fs:fs,
    signal: new AbortController().signal, stdin: (async function* (): AsyncGenerator<Uint8Array> {})(),
    stdout: {async write(bytes) {stdout.push(bytes.slice());}},
    stderr: {async write(bytes) {stderr.push(bytes.slice());}}
  });
  assert.deepEqual([result.exitCode, Buffer.concat(stderr).toString(), Buffer.concat(stdout)], expected);
  assert.deepEqual(await readFuseFile(fs, "/in.pdf"), new Uint8Array(bytes));
  assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
});
