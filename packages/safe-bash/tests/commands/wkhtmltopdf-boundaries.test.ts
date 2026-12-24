import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";

import assert from "node:assert/strict";
import test from "node:test";
import { Shell, createMemoryFuseFileSystem, standardCommands } from "../../src/core.js";
import { wkhtmltopdfCommands, wkhtmltopdfLimits, type StaticRenderer } from "../../src/commands/wkhtmltopdf/index.js";

const encoder = new TextEncoder();

test("actual Shell pipelines, redirects and sh VFS invocation preserve binary output and dispose", async () => {
  const fs = createMemoryFuseFileSystem();
  let opened = 0;
  let closed = 0;
  const renderer: StaticRenderer = {
    profile: { id: "memory-boundary-control", features: [] },
    async open(request) {
      opened++;
      assert.equal(new TextDecoder().decode(request.inputs[0]), "<p>chunked</p>");
      return { success: true, errorCode: 0,
        chunks: (async function* () { yield Uint8Array.of(37, 80); yield Uint8Array.of(0, 255); })(),
        async close() { closed++; },
      };
    },
  };
  const shell = new Shell({ fs: fs }).use(wkhtmltopdfCommands({ limits: wkhtmltopdfLimits, renderer }));
  shell.use(standardCommands());
  try {
    const pipeline = await shell.exec("printf '<p>chunked</p>' | wkhtmltopdf - - | cat > /pipe.pdf");
    assert.equal(pipeline.exitCode, 0, pipeline.stderr);
    assert.deepEqual(await readFuseFile(fs, "/pipe.pdf"), Uint8Array.of(37, 80, 0, 255));
    await writeFuseFile(fs, "/input.html", encoder.encode("<p>chunked</p>"));
    await writeFuseFile(fs, "/convert.sh", encoder.encode("wkhtmltopdf /input.html /script.pdf\n"));
    const script = await shell.exec("sh /convert.sh");
    assert.equal(script.exitCode, 0, script.stderr);
    assert.deepEqual(await readFuseFile(fs, "/script.pdf"), Uint8Array.of(37, 80, 0, 255));
  } finally { await shell.dispose(); }
  assert.equal(opened, 2);
  assert.equal(closed, opened);
});

test("Shell redirects have partial effects independently of PDF staging", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/existing.pdf", encoder.encode("old"));
  const shell = new Shell({ fs: fs }).use(wkhtmltopdfCommands());
  try {
    const result = await shell.exec("wkhtmltopdf /missing.html - > /existing.pdf");
    assert.equal(result.exitCode, 1);
    assert.equal(result.stderr, "wkhtmltopdf: ENOENT: ENOENT: no such file or directory, lookup '/missing.html'\n");
    assert.equal((await readFuseFile(fs, "/existing.pdf")).length, 0);
  } finally { await shell.dispose(); }
});

test("actual Shell preserves distinct single-job loader statuses and failed-output isolation", async () => {
  for (const [errorCode, expected] of [[404, 2], [401, 3], [500, 1]] as const) {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input.html", encoder.encode("html"));
    await writeFuseFile(fs, "/output.pdf", encoder.encode("old"));
    let closed = 0;
    const shell = new Shell({ fs: fs }).use(wkhtmltopdfCommands({ limits: wkhtmltopdfLimits,
      renderer: { profile: { id: "loader-status-control", features: [] }, async open() {
        return { success: true, errorCode, chunks: [encoder.encode("must not publish")], async close() { closed++; } };
      } },
    }));
    try {
      const result = await shell.exec("wkhtmltopdf /input.html /output.pdf");
      assert.equal(result.exitCode, expected);
      assert.ok(result.stderr.includes(`http error: ${errorCode}`));
      assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/output.pdf")), "old");
    } finally { await shell.dispose(); }
    assert.equal(closed, 1);
  }
});

test("bundled renderer honors input options and preserves output for unsupported flags", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(wkhtmltopdfCommands());
  const original = encoder.encode("existing PDF");
  await writeFuseFile(fs, "/input.html", encoder.encode("<p>Report</p>"));
  await writeFuseFile(fs, "/output.pdf", original);
  try {
    const unsupported = await shell.exec("wkhtmltopdf --no-print-media-type /input.html /output.pdf");
    assert.equal(unsupported.exitCode, 1);
    assert.ok(unsupported.stderr.includes("UNSUPPORTED_CAPABILITY"));
    assert.ok(unsupported.stderr.includes("--no-print-media-type"));
    assert.deepEqual(await readFuseFile(fs, "/output.pdf"), original);

    await writeFuseFile(fs, "/input.html", Buffer.from('<p>caf\xe9</p><table><tr><td><img src="data:image/png;base64,AAAA"></td></tr></table>', "latin1"));
    const supported = await shell.exec("wkhtmltopdf --encoding windows-1252 --no-images --minimum-font-size 16 /input.html /output.pdf");
    assert.equal(supported.exitCode, 0, supported.stderr);
    assert.equal(new TextDecoder().decode((await readFuseFile(fs, "/output.pdf")).subarray(0, 5)), "%PDF-");
  } finally { await shell.dispose(); }
});

test("Shell rejects unsupported report images without replacing the output", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.html", encoder.encode('<p>Report</p><img src="logo.jpg">'));
  await writeFuseFile(fs, "/output.pdf", encoder.encode("old"));
  const shell = new Shell({ fs }).use(wkhtmltopdfCommands());
  try {
    const result = await shell.exec("wkhtmltopdf /input.html /output.pdf");
    assert.equal(result.exitCode, 1);
    assert.ok(result.stderr.includes("UNSUPPORTED_CAPABILITY"), result.stderr);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/output.pdf")), "old");
  } finally { await shell.dispose(); }
});

test("Shell rejects unsupported table spans and formatting without replacing output", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(wkhtmltopdfCommands());
  try {
    for (const cell of ['<td rowspan="2">Spanning</td>', '<td><b>Bold</b></td>']) {
      await writeFuseFile(fs, "/input.html", encoder.encode(`<table><tr>${cell}</tr></table>`));
      await writeFuseFile(fs, "/output.pdf", encoder.encode("old"));
      const result = await shell.exec("wkhtmltopdf /input.html /output.pdf");
      assert.equal(result.exitCode, 1);
      assert.ok(result.stderr.includes("UNSUPPORTED_CAPABILITY"), result.stderr);
      assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/output.pdf")), "old");
    }
  } finally { await shell.dispose(); }
});
