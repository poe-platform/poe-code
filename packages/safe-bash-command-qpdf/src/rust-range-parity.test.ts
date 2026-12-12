import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {createMemoryFuseFileSystem} from "@poe-code/safe-fs";
import {createCommandArguments} from "safe-bash-contracts";
import {createQpdfCommand, runQpdfCli} from "./index.js";

interface Report {status: number; stdout: string; stderr: string}
const fixtures = JSON.parse(readFileSync(new URL("../../safe-bash-rust/tests/fixtures/qpdf-range-parity.json", import.meta.url), "utf8")) as (Report & {corpus: string; name: string; args: string[]; buffered?: Report; retained?: Report})[];

for (const fixture of fixtures) it(`preserves both JavaScript range routes: ${fixture.corpus}/${fixture.name}/${fixture.args.join(" ")}`, async () => {
  const {cases} = JSON.parse(readFileSync(new URL(`../../safe-bash-rust/tests/fixtures/${fixture.corpus}.json`, import.meta.url), "utf8")) as {cases: Record<string, {pdf: string}>};
  const bytes = Buffer.from(cases[fixture.name]!.pdf, "base64");
  const args = fixture.args;
  // Count-only retained reads do not inspect or repair unrelated streams.
  const countOnly = args.includes("--show-npages") && fixture.stderr.startsWith("WARNING: in.pdf: Recovered stream length");
  const retainedWant = fixture.retained ?? fixture;
  const expected = [countOnly ? 0 : retainedWant.status, countOnly ? "" : retainedWant.stderr, Buffer.from(retainedWant.stdout, "base64")];
  const files = new Map([["in.pdf", bytes], ["out.pdf", new TextEncoder().encode("KEEP")]]);
  const buffered = await runQpdfCli(args, files);
  const bufferedWant = fixture.buffered ?? fixture;
  assert.deepEqual([buffered.exitCode, buffered.stderr, Buffer.from(buffered.stdoutBytes ?? buffered.stdout)],
    [bufferedWant.status, bufferedWant.stderr, Buffer.from(bufferedWant.stdout, "base64")]);
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/scratch");
  await writeFuseFile(fs, "/in.pdf", bytes);
  await writeFuseFile(fs, "/out.pdf", new TextEncoder().encode("KEEP"));
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [], carrier = createCommandArguments(args);
  const result = await createQpdfCommand().execute({
    command: "qpdf", args: carrier.args, argumentValues: carrier, cwd: "/", env: {TMPDIR: "/scratch"}, fs:fs,
    signal: new AbortController().signal, stdin: (async function* (): AsyncGenerator<Uint8Array> {})(),
    stdout: {async write(bytes) {stdout.push(bytes.slice());}},
    stderr: {async write(bytes) {stderr.push(bytes.slice());}}
  });
  assert.deepEqual([result.exitCode, Buffer.concat(stderr).toString(), Buffer.concat(stdout)], expected);
  assert.deepEqual(await readFuseFile(fs, "/in.pdf"), new Uint8Array(bytes));
  assert.deepEqual(files.get("in.pdf"), bytes);
  assert.deepEqual(files.get("out.pdf"), new TextEncoder().encode("KEEP"));
  assert.deepEqual(await readFuseFile(fs, "/out.pdf"), new TextEncoder().encode("KEEP"));
  assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
});
