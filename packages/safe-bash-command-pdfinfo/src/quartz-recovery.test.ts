import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { it } from "node:test";
import { createPdfinfoCommand } from "./index.js";

for (const [zero, stray] of [[true, false], [false, true], [true, true]]) {
  it(`inspects zero-offset entries=${zero} and stray metadata=${stray}`, async () => {
    let text = "%PDF-1.3\n";
    const offsets = ["<< /Type /Catalog /Pages 2 0 R /MarkInfo << /Marked true >> >>", "<< /Type /Pages /Kids [3 0 R] /Count 1 >>", "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 611.976 791.968] >>", `<< /Subject (W-9) ${stray ? "(SPDF) (1112)" : ""} >>`].map((body, i) => {
      const offset = text.length; text += `${i + 1} 0 obj ${body} endobj\n`; return offset;
    });
    const xref = text.length;
    text += `xref\n0 6\n0000000000 65535 f \n${offsets.map(offset => String(offset).padStart(10, "0") + " 00000 n \n").join("")}0000000000 00000 ${zero ? "n" : "f"} \ntrailer\n<< /Size 6 /Root 1 0 R /Info 4 0 R >>\nstartxref\n${xref}\n%%EOF`;
    const bytes = new TextEncoder().encode(text), fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/input.pdf", bytes);
    let stdout = "", stderr = "";
    try {
      const result = await createPdfinfoCommand().execute({ command: "pdfinfo", args: ["/input.pdf"], cwd: "/", env: { TMPDIR: "/scratch" }, fs, signal: new AbortController().signal,
        stdin: { async *[Symbol.asyncIterator]() {} }, stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } }, stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } } });
      assert.equal(result.exitCode, 0);
      for (const [key, value] of [["Pages", "1"], ["Form", "none"], ["Tagged", "yes"], ["Optimized", "no"], ["PDF version", "1.3"]]) {
        assert.equal(stdout.split("\n").find(line => line.startsWith(key + ":"))?.split(":").slice(1).join(":").trim(), value);
      }
      assert.ok(stdout.includes("611.976 x 791.968 pts"), stderr);
      assert.deepEqual(await readFuseFile(fs, "/input.pdf"), bytes);
      assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
    } finally { await fs.destroy(); }
  });
}
