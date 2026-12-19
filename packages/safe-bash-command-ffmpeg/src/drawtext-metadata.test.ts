import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

async function render(text: string, options = "", prefix = "") {
  const volume = Volume.fromJSON({ "/in": Buffer.alloc(192 * 24) });
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(), {
    command: "ffmpeg",
    args: ["-v", "error", "-f", "rawvideo", "-pix_fmt", "gray", "-s", "192x24", "-i", "/in",
      "-vf", `${prefix}drawtext=text='${text}':fontsize=12:fontcolor=white:x=2:y=2${options}`,
      "-pix_fmt", "gray", "-f", "rawvideo", "/out"],
    cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  }, volume);
  assert.equal(result.exitCode, 0, stderr);
  const output = volume.readFileSync("/out") as Buffer;
  assert.equal(output.length, 192 * 24);
  return output;
}

for (const expansion of ["", ":expansion=normal"]) {
  it(`renders missing drawtext metadata fallback${expansion || " by default"}`, async () => {
    const literal = await render("3");
    assert.ok(literal.some(byte => byte !== 0), "the control must render text");
    assert.deepEqual(await render("%{metadata\\:absent\\:3}", expansion), literal);
    assert.deepEqual(await render("%{metadata\\:absent\\:}", expansion), Buffer.alloc(192 * 24));
    assert.deepEqual(await render("%{metadata\\:absent}", expansion), Buffer.alloc(192 * 24));
    assert.deepEqual(await render("A%{metadata\\:absent\\:3}B%{n}%{frame_num}", expansion), await render("A3B00"));
  });
}

it("uses existing frame metadata before the drawtext fallback", async () => {
  assert.deepEqual(await render("%{metadata\\:label\\:3}", "", "metadata=mode=add:key=label:value=7,"), await render("7"));
  assert.deepEqual(await render("%{metadata\\:toString\\:3}", "", "metadata=mode=add:key=label:value=7,"), await render("3"));
});

it("keeps drawtext metadata literal when expansion is disabled", async () => {
  const literal = await render("%{metadata\\:absent\\:3}", ":expansion=none");
  assert.ok(literal.some(byte => byte !== 0));
  assert.notDeepEqual(literal, await render("3"));
});

it("preserves drawtext frame-number expansions", async () => {
  const zero = await render("0");
  for (const text of ["%{n}", "%{frame_num}"]) assert.deepEqual(await render(text), zero);
});

it("preserves escaped separators inside metadata fallback text", async () => {
  assert.deepEqual(await render(String.raw`%{metadata\:absent\:A\\\:B}`), await render(String.raw`A\:B`));
});

it("does not expand metadata fallback text recursively", async () => {
  assert.deepEqual(await render(String.raw`%{metadata\:absent\:%{n\\}}`), await render("%{n}", ":expansion=none"));
});
