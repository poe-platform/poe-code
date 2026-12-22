import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// Complete multi-frame Y/U/V/A bytes recorded with FFmpeg 7.0.2.
const cases = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/yaepblur.json.gz", import.meta.url))).toString()) as {
  case: { name: string; args: string[]; files: Record<string, [string, string]> };
  reference: { hex: string };
}[];

async function run(fixture: typeof cases[number], filter?: string) {
  const files = Object.fromEntries(Object.entries(fixture.case.files).map(([name, [hex]]) => [`/${name}`, Buffer.from(hex, "hex")]));
  const volume = Volume.fromJSON({ ...files, "/out": "KEEP" });
  const args = [...fixture.case.args];
  if (filter) args[args.indexOf("-filter_complex") + 1] = `[0:v]${filter}[v]`;
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(), {
    args: ["-y", ...args], cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
  } as never, volume);
  assert.deepEqual(volume.readFileSync("/0"), files["/0"]);
  return { ...result, stderr, output: volume.readFileSync("/out") as Buffer };
}

for (const fixture of cases) {
  it(`matches recorded ${fixture.case.name}`, async () => {
    const result = await run(fixture);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.deepEqual(result.output, Buffer.from(fixture.reference.hex, "hex"));
  });
}

for (const filter of ["null", "yaepblur=p=0", "yaepblur=r=0", "yaepblur=enable=0"]) {
  it(`preserves every input plane for ${filter}`, async () => {
    const result = await run(cases[0]!, filter);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(result.output, Buffer.from(cases[0]!.case.files["0"]![0], "hex"));
  });
}

for (const option of ["r=-1", "r=2147483648", "s=0", "s=2147483648", "p=16", "p=-1", "radius=no", "unknown=1"]) {
  it(`rejects ${option} before replacing output`, async () => {
    const result = await run(cases[0]!, `yaepblur=${option}`);
    assert.notEqual(result.exitCode, 0);
    assert.match(result.stderr, /yaepblur/);
    assert.equal(result.output.toString(), "KEEP");
  });
}

it("filters only enabled frames while preserving timing and all four planes", async () => {
  const fixture = cases[0]!, input = Buffer.from(fixture.case.files["0"]![0], "hex");
  const expected = Buffer.from(input);
  Buffer.from(fixture.reference.hex, "hex").copy(expected, 256, 256, 512);
  const result = await run(fixture, "yaepblur=r=1:s=128:p=1:enable='eq(t,0.25)'");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.output, expected);
});
