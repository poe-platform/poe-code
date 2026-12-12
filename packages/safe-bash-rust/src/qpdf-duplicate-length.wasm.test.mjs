import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createRustWasmBash } from "./index.js";

for (const lengths of ["/Length 4", "/Length 4 /Length 4", "/Length 2 /Length 4"]) {
  test(`qpdf normalizes stream lengths: ${lengths}`, async () => {
    let pdf = "%PDF-1.4\n";
    const offsets = [];
    for (const body of [
      "<< /Type /Catalog /Pages 2 0 R >>",
      "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
      "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /Resources << >> /Contents 4 0 R >>",
      `<< ${lengths} /Custom (kept) >>\nstream\nq Q\n\nendstream`,
    ]) {
      offsets.push(pdf.length);
      pdf += `${offsets.length} 0 obj\n${body}\nendobj\n`;
    }
    const xref = pdf.length;
    pdf += "xref\n0 5\n0000000000 65535 f \n";
    for (const offset of offsets) pdf += `${String(offset).padStart(10, "0")} 00000 n \n`;
    pdf += `trailer << /Size 5 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
    const input = new TextEncoder().encode(pdf);
    const shell = await createRustWasmBash({ forceNative: true, cwd: "/", files: { "/in.pdf": input } });
    try {
      for (const options of ["", "--stream-data=uncompress", "--pages . 1 --"]) {
        const result = await shell.exec(`qpdf in.pdf ${options} out.pdf`);
        assert.deepEqual([result.exitCode, result.stderr], [0, ""]);
        assert.equal(shell._companion, null);
        const output = new TextDecoder().decode(await readFuseFile(shell.fs, "/out.pdf"));
        assert.equal(output.split("/Length").length - 1, 1, options);
        const pages = await shell.exec("qpdf out.pdf --show-pages");
        const id = pages.stdout.split("content:\n")[1].trim().split(" ")[0];
        const dictionary = await shell.exec(`qpdf out.pdf --show-object=${id}`);
        assert.ok(dictionary.stdout.includes("/Custom (kept)"));
        const stream = await shell.exec(`qpdf out.pdf --show-object=${id} --filtered-stream-data`);
        assert.deepEqual([stream.exitCode, stream.stdout], [0, "q Q\n"]);
        const raw = await shell.exec(`qpdf out.pdf --show-object=${id} --raw-stream-data`);
        assert.ok(dictionary.stdout.includes(`/Length ${raw.stdoutBytes.length} `));
        assert.deepEqual(await readFuseFile(shell.fs, "/in.pdf"), input);
      }
    } finally { await shell.dispose(); }
  });
}
