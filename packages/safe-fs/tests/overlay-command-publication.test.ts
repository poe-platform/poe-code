import { mkdirFusePath, symlinkFusePath, setattrFusePath } from "../src/fs/fuse-path-mutations.js";
import { writeFuseFile, readFuseFile, statFusePath, readFuseDirectory, readlinkFusePath } from "../src/fs/fuse-runtime.js";
import assert from "node:assert/strict";
import { test } from "vitest";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { createOverlayFuseFileSystem } from "../src/fs/overlay/index.js";
import { Shell } from "../../safe-bash/src/shell/index.js";
import { diffPatchCommands } from "../../safe-bash/src/commands/diff-patch/index.js";
import { createDocxCommand, createDocxCommands, docxCommands } from "../../safe-bash/src/commands/docx/index.js";
import { createPptxCommand, createPptxCommands, pptxCommands } from "../../safe-bash/src/commands/pptx/index.js";

for (const overlay of [false, true]) test(`patch publishes root files (overlay=${overlay})`, async () => {
  const lower = createMemoryFuseFileSystem();
  await writeFuseFile(lower, "/in.md", new TextEncoder().encode("old\n"));
  await writeFuseFile(lower, "/change.patch", new TextEncoder().encode("--- /in.md\n+++ /in.md\n@@ -1 +1 @@\n-old\n+new\n"));
  const upper = createMemoryFuseFileSystem();
  const fs = overlay ? createOverlayFuseFileSystem({ lower, upper }) : lower;
  const shell = new Shell({ fs: fs }).use(diffPatchCommands());
  try {
    const result = await shell.exec("patch /in.md /change.patch");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/in.md")), "new\n");
  } finally { await shell.dispose(); await fs.destroy(); await lower.destroy(); await upper.destroy(); }
});

test("document factories supply usable default engines", async () => {
  assert.equal(createDocxCommand().name, "docx");
  assert.equal(createDocxCommands().length, 1);
  assert.equal(createPptxCommand().name, "pptx");
  assert.equal(createPptxCommands().length, 1);
  const upper = createMemoryFuseFileSystem(), lower = createMemoryFuseFileSystem();
  const fs = createOverlayFuseFileSystem({ lower, upper });
  const shell = new Shell({ fs })
    .use(docxCommands()).use(pptxCommands());
  try {
    for (const name of ["docx", "pptx"]) {
      const result = await shell.exec(`${name} --help`);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.ok(result.stdout.includes(name));
    }
  } finally { await shell.dispose(); await fs.destroy(); await lower.destroy(); await upper.destroy(); }
});

import { archiveCommands } from "../../safe-bash/src/commands/archive/index.js";
import { csplitCommands } from "../../safe-bash/src/commands/csplit/index.js";
import { applyPatchCommands } from "../../safe-bash/src/commands/apply-patch/index.js";
import { mmdcCommands } from "../../safe-bash/src/core.js";
import { wkhtmltopdfCommands } from "../../safe-bash/src/commands/wkhtmltopdf/index.js";
import { htmlqCommands } from "../../safe-bash/src/commands/htmlq/index.js";
import { pandocCommands } from "../../safe-bash/src/commands/pandoc/index.js";

test("overlay supports command output publication and archive extraction", async () => {
  const lower = createMemoryFuseFileSystem();
  for (const [path, text] of Object.entries({
    "/in.md": "# Hello\nworld\nline3\n",
    "/page.html": '<html><body><h1 class="title">Hi</h1></body></html>\n',
    "/diag.mmd": "graph TD\nA-->B\n",
  })) await writeFuseFile(lower, path, new TextEncoder().encode(text));
  await mkdirFusePath(lower, "/nested");
  await writeFuseFile(lower, "/nested/file", new TextEncoder().encode("nested bytes"));
  const upper = createMemoryFuseFileSystem();
  const fs = createOverlayFuseFileSystem({ lower, upper });
  await mkdirFusePath(fs, "/out");
  const shell = new Shell({ fs: fs }).use(archiveCommands()).use(csplitCommands()).use(applyPatchCommands())
    .use(mmdcCommands()).use(wkhtmltopdfCommands()).use(htmlqCommands()).use(pandocCommands())
    .use(docxCommands()).use(pptxCommands());
  try {
    for (const [command, output] of [
      ["mmdc -i /diag.mmd -o /diag.svg", "/diag.svg"],
      ["wkhtmltopdf /page.html /page.pdf", "/page.pdf"],
      ["htmlq -f /page.html -o /out.html .title", "/out.html"],
      ["pandoc /in.md -o /converted.html", "/converted.html"],
      ["csplit /in.md 2", "/xx00"],
      ["zip /arch.zip /in.md", "/arch.zip"],
      ["tar -cf /arch.tar /in.md /nested", "/arch.tar"],
      ["tar -xf /arch.tar -C /out", "/out/in.md"],
      ["docx create --output /document.docx", "/document.docx"],
      ["docx extract /document.docx --output-dir /extracted --allow-partial-output", "/extracted/manifest.json"],
      ["pptx create --output /deck.pptx", "/deck.pptx"],
    ]) {
      const result = await shell.exec(command!);
      assert.equal(result.exitCode, 0, `${command}: ${result.stderr} ${result.stdout}`);
      assert.ok((await readFuseFile(fs, output!)).length > 0, output);
    }
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/out/nested/file")), "nested bytes");
    const snapshot = async (layer: ReturnType<typeof createMemoryFuseFileSystem>) => {
      const entries = new Map<string, string | Uint8Array>();
      const directories = ["/"];
      for (const directory of directories) {
        for (const entry of await readFuseDirectory(layer, directory)) {
          const path = `${directory}${new TextDecoder().decode(entry.name)}`;
          entries.set(path, entry.type === "file" ? (await readFuseFile(layer, path)).slice() : entry.type);
          if (entry.type === "directory") directories.push(`${path}/`);
        }
      }
      return entries;
    };
    const lowerBeforePatch = await snapshot(lower);
    const upperBeforePatch = await snapshot(upper);
    const result = await shell.exec("apply_patch", { stdin: "*** Begin Patch\n*** Update File: /in.md\n@@\n-# Hello\n+# Updated\n*** End Patch\n" });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "Success. Updated the following files:\nM /in.md\n");
    assert.equal(result.stderr, "");
    assert.deepEqual(await snapshot(lower), lowerBeforePatch);
    upperBeforePatch.set("/in.md", new TextEncoder().encode("# Updated\nworld\nline3\n"));
    assert.deepEqual(await snapshot(upper), upperBeforePatch);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/in.md")), "# Updated\nworld\nline3\n");
    assert.equal(new TextDecoder().decode(await readFuseFile(lower, "/in.md")), "# Hello\nworld\nline3\n");
  } finally { await shell.dispose(); await fs.destroy(); await lower.destroy(); await upper.destroy(); }
});
