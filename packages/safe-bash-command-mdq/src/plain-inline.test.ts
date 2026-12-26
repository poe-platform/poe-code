import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { toByteSource } from "safe-bash-contracts/io";
import { createMdqCommand } from "./index.js";

// Recorded native mdq v0.10.0 outputs. Inline selections concatenate even when
// they came from separate blocks; selected blocks retain their own spacing.
const fixtures = [
  { name: "adjacent links", input: "[A](/a) [B](/b)\n", selector: "[]()", stdout: "AB\n" },
  { name: "links in paragraphs", input: "[A](/a)\n\n[B](/b)\n", selector: "[]()", stdout: "AB\n" },
  { name: "links in sections", input: "# One\n[A](/a)\n\n# Two\n[B](/b)\n", selector: "[]()", stdout: "AB\n" },
  { name: "adjacent images", input: "![A](/a) ![B](/b)\n", selector: "![]()", stdout: "AB\n" },
  { name: "images in paragraphs", input: "![A](/a)\n\n![B](/b)\n", selector: "![]()", stdout: "AB\n" },
  { name: "images in sections", input: "# One\n![A](/a)\n\n# Two\n![B](/b)\n", selector: "![]()", stdout: "AB\n" },
  { name: "image soft break and Unicode", input: "![A\n日本語😀](/a) ![C](/c)\n", selector: "![]()", stdout: "A\n日本語😀C\n" },
  { name: "label soft break", input: "[A\nB](/a) [C](/c)\n", selector: "[]()", stdout: "A\nBC\n" },
  { name: "formatting and Unicode", input: "[**A**](/a) [日本語😀](/b)\n", selector: "[]()", stdout: "A日本語😀\n" },
  { name: "single link", input: "[A](/a)\n", selector: "[]()", stdout: "A\n" },
  { name: "empty labels", input: "[](/a) [](/b)\n", selector: "[]()", stdout: "" },
  { name: "no matches", input: "A\n", selector: "[]()", stdout: "", exitCode: 1 },
  { name: "paragraphs", input: "A\n\nB\n", selector: "P:", stdout: "A\nB\n", breaks: "A\n\nB\n" },
  { name: "sections", input: "# One\nA\n\n# Two\nB\n", selector: "#", stdout: "One\nA\nTwo\nB\n", breaks: "One\n\nA\n\nTwo\n\nB\n" },
  { name: "inline HTML", input: "text <b>A</b> and <i>B</i>\n", selector: "</>", stdout: "<b>\n</b>\n<i>\n</i>\n", breaks: "<b>\n\n</b>\n\n<i>\n\n</i>\n" },
  { name: "task list", input: "- [x] done\n- [ ] todo\n", selector: "- [?]", stdout: "done\ntodo\n", breaks: "done\n\ntodo\n" }
];

for (const fixture of fixtures) for (const flag of ["", "--no-br", "--br"]) for (const route of ["stdin", "file"]) {
  test(`plain ${fixture.name} (${flag || "default"}, ${route})`, async () => {
    const fs = createMemoryFuseFileSystem();
    const input = new TextEncoder().encode(fixture.input);
    try {
      if (route === "file") await writeFuseFile(fs, "/input.md", input);
      const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
      const args = ["-o", "plain", ...(flag ? [flag] : []), "--", fixture.selector, ...(route === "file" ? ["input.md"] : [])];
      const result = await createMdqCommand().execute({
        command: "mdq", args, cwd: "/", env: {}, fs,
        signal: new AbortController().signal, stdin: toByteSource(route === "stdin" ? input : new Uint8Array()),
        stdout: { async write(bytes) { stdout.push(Uint8Array.from(bytes)); } },
        stderr: { async write(bytes) { stderr.push(Uint8Array.from(bytes)); } }
      });
      assert.equal(result.exitCode, fixture.exitCode ?? 0);
      assert.equal(Buffer.concat(stdout).toString(), flag === "--br" ? fixture.breaks ?? fixture.stdout : fixture.stdout);
      assert.equal(Buffer.concat(stderr).toString(), "");
      if (route === "file") assert.deepEqual(await readFuseFile(fs, "/input.md"), input);
    } finally {
      await fs.destroy();
    }
  });
}
