import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { runPdftohtmlCli } from "./index.js";

for (const mode of [[], ["-xml"]]) {
  for (const output of [["sub/report.html"], ["-"], ["-stdout"]]) {
    it(`places HTML images alongside output: ${[...mode, ...output].join(" ")}`, async () => {
      const doc = PdfDocument.create();
      const page = doc.addPage([8, 8]);
      page.drawImage(doc.embedRgbImage(1, 1, new Uint8Array([255, 0, 0])), { x: 0, y: 0, width: 8, height: 8 });
      const files = new Map([["in.pdf", doc.save()]]);
      const result = await runPdftohtmlCli([...mode, "in.pdf", ...output], files);
      assert.equal(result.exitCode, 0, result.stderr);
      if (output[0] === "sub/report.html") {
        const image = mode.length === 0 ? "report-1_1.png" : "report.html-1_1.png";
        assert.ok(files.has("sub/" + image));
        assert.ok(new TextDecoder().decode(files.get(mode.length === 0 ? "sub/reports.html" : "sub/report.html.xml")).includes(`src="${image}"`));
      } else {
        const name = output[0] === "-" ? "--1_1.png" : "in-1_1.png";
        assert.deepEqual([...files.keys()], ["in.pdf", name]);
        assert.ok(result.stdout.includes(`src="${name}"`));
        assert.ok(result.stdout.includes("<image") || result.stdout.includes("<img"));
      }
      assert.equal(files.has("report-1_1.png"), false);
    });
  }
}
