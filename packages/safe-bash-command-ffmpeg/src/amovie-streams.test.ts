import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { createFfmpegCommand } from "./index.js";
import { executeWithFiles } from "./test-filesystem.test.js";

const fixtures = JSON.parse(readFileSync(new URL("./amovie-streams-fixtures.json", import.meta.url), "utf8")) as {
  limits: Record<string, number>;
  cases: { case: { name: string; args: string[]; inputHex: string; files: Record<string, string> }; reference: { hex: string } }[];
};

for (const { case: sample, reference } of fixtures.cases) {
  it(`amovie selects the recorded audio stream: ${sample.name}`, async () => {
    const files = new Map<string, Uint8Array>([["/in", Buffer.from(sample.inputHex, "hex")],
      ...Object.entries(sample.files).map(([path, hex]): [string, Uint8Array] => [path, Buffer.from(hex, "hex")])]);
    let stderr = "";
    const result = await executeWithFiles(createFfmpegCommand({ limits: fixtures.limits }), {
      command: "ffmpeg", args: sample.args, cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
    }, files);
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(Buffer.from(files.get("/out")!).toString("hex"), reference.hex);
  });
}

for (const selector of ["2", "-1", "0+1", "", "1.5", "9007199254740992"]) {
  it(`amovie rejects an invalid or absent selected stream: ${selector}`, async () => {
    const sample = fixtures.cases[0]!.case;
    const files = new Map<string, Uint8Array>(Object.entries({ "/in": sample.inputHex, ...sample.files })
      .map(([path, hex]) => [path, Buffer.from(hex, "hex")]));
    const args = [...sample.args];
    args[args.indexOf("-filter_complex") + 1] = `amovie=filename=/dual.mka:streams=${selector}[a]`;
    let stderr = "";
    const result = await executeWithFiles(createFfmpegCommand({ limits: fixtures.limits }), {
      command: "ffmpeg", args, cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
    }, files);
    assert.notEqual(result.exitCode, 0);
    assert.match(stderr, /amovie: (expected one stream index|no audio stream)/);
    assert.equal(files.has("/out"), false);
  });
}
