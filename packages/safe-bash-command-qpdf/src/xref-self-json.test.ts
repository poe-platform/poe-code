import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createQpdfCommand, runQpdfCli, runQpdfCliSync } from "./index.js";

function inputPdf(mode: string): Buffer {
  let body = "%PDF-1.7\n";
  const offsets: number[] = [];
  for (const value of ["<< /Type /Catalog /Pages 2 0 R >>", "<< /Type /Pages /Kids [3 0 R] /Count 1 >>", "<< /Type /Page /Parent 2 0 R /Resources << >> /MediaBox [0 0 100 100] >>"]) {
    offsets.push(body.length);
    body += `${offsets.length} 0 obj\n${value}\nendobj\n`;
  }
  const xrefOffset = body.length;
  if (mode === "explicit") offsets.push(xrefOffset);
  const data = Buffer.alloc(offsets.length * 3);
  offsets.forEach((offset, index) => { data[index * 3] = 1; data.writeUInt16BE(offset, index * 3 + 1); });
  const bytes = Buffer.concat([Buffer.from(body + `4 0 obj\n<< /Type /XRef /Size 5 /Root 1 0 R /Index [1 ${offsets.length}] /W [1 2 0] /Length ${data.length} >>\nstream\n`), data,
    Buffer.from(`\nendstream\nendobj\nstartxref\n${xrefOffset}\n%%EOF\n`)]);
  if (mode !== "historical") return bytes;
  return Buffer.concat([bytes, Buffer.from(`xref\n4 1\n0000000000 00001 f \ntrailer\n<< /Size 5 /Root 1 0 R /Prev ${xrefOffset} >>\nstartxref\n${bytes.length}\n%%EOF\n`)]);
}

for (const mode of ["missing", "explicit", "historical"]) for (const version of [1, 2]) for (const route of ["command", "async", "sync"]) {
  it(`enumerates only active recovered xref streams: ${mode}, JSON ${version}, ${route}`, async () => {
    const input = inputPdf(mode);
    const args = [version === 1 ? "--json=1" : "--json", "in.pdf"];
    let result;
    if (route === "command") {
      const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/in.pdf", input);
      const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
      const status = await createQpdfCommand().execute({ command: "qpdf", args, cwd: "/", env: { TMPDIR: "/scratch" }, fs: fs,
        signal: new AbortController().signal, stdin: (async function* () {})(),
        stdout: { async write(bytes) { stdout.push(bytes.slice()); } }, stderr: { async write(bytes) { stderr.push(bytes.slice()); } } });
      result = { ...status, stdout: Buffer.concat(stdout).toString(), stderr: Buffer.concat(stderr).toString() };
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in.pdf")), input);
      assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
    } else {
      const files = new Map([["in.pdf", input]]);
      result = route === "async" ? await runQpdfCli(args, files) : runQpdfCliSync(args, files);
    }
    assert.equal(result.exitCode, mode === "missing" ? 3 : 0, result.stderr);
    assert.equal(result.stderr, mode === "missing" ? "WARNING: in.pdf: xref entry for the xref stream itself is missing - a common error handled correctly by qpdf and most other applications\nqpdf: operation succeeded with warnings\n" : "");
    const json = JSON.parse(result.stdout);
    if (mode === "historical") {
      assert.equal(version === 1 ? json.objects["4 0 R"] : json.qpdf[1]["obj:4 0 R"], undefined);
      if (version === 1) assert.equal(json.objectinfo["4 0 R"], undefined);
    } else {
      const dict = { "/Type": "/XRef", "/Size": 5, "/Root": "1 0 R", "/Index": [1, mode === "explicit" ? 4 : 3], "/W": [1, 2, 0], "/Length": mode === "explicit" ? 12 : 9 };
      if (version === 1) {
        assert.deepEqual(json.objects["4 0 R"], dict);
        assert.deepEqual(json.objectinfo["4 0 R"], { stream: { is: true, length: dict["/Length"], filter: null } });
      } else {
        assert.equal(json.qpdf[0].maxobjectid, 4);
        assert.deepEqual(json.qpdf[1]["obj:4 0 R"].stream.dict, dict);
      }
    }
  });
}
