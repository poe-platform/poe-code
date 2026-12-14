import { readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { PdfDocument, cosArray, cosDict, cosName, cosNumber, cosString, cosStream, dictSet } from "@poe-code/pdf-ast";
import { createPdfinfoCommand, inspectPdfBytes, runPdfinfoCli } from "./index.js";

for (const retained of [false, true]) {
  for (const comprehensive of [false, true]) {
    it(`prints Poppler JavaScript labels and occurrence order (retained=${retained}, all events=${comprehensive})`, async () => {
      const doc = PdfDocument.create();
      const page = doc.addPage();
      const root = doc.cos.resolveDict(doc.cos.rootRef)!;
      const action = (text: string, stream = false) => doc.cos.allocateObject(cosDict({
        S: cosName("JavaScript"),
        JS: stream ? doc.cos.allocateObject(cosStream(new TextEncoder().encode(text))) : cosString(text),
      }));
      const named = action("var x = 1;", true);
      const click = action("click();");
      // A cycle must stop within each occurrence without hiding a later occurrence.
      dictSet(doc.cos.resolveDict(click)!, "Next", click);
      dictSet(root, "OpenAction", action('app.alert("opened");'));
      dictSet(root, "Names", cosDict({ JavaScript: cosDict({ Names: cosArray([cosString("init"), named]) }) }));
      const widget = doc.cos.allocateObject(cosDict({
        Type: cosName("Annot"), Subtype: cosName("Widget"), FT: cosName("Btn"), Ff: cosNumber(65536),
        T: cosString("b"), Rect: cosArray([72, 600, 172, 620].map(value => cosNumber(value))), P: page.ref,
        A: click, AA: cosDict({ U: action("up();") }),
      }));
      dictSet(root, "AcroForm", cosDict({ Fields: cosArray([widget]) }));
      dictSet(page.pageDict, "AA", cosDict({ O: action("pageOpen();") }));
      dictSet(page.pageDict, "Annots", cosArray([widget]));
      let expected = 'Name Dictionary "init":\nvar x = 1;\n\nOpen Document Action:\napp.alert("opened");\n\n';
      if (comprehensive) {
        dictSet(root, "AA", cosDict({ DP: action("printed"), WP: action("printing"), DS: action("saved"), WS: action("saving"), WC: action("closing") }));
        expected += "Before Close Document:\nclosing\n\nBefore Save Document:\nsaving\n\nAfter Save Document:\nsaved\n\nBefore Print Document:\nprinting\n\nAfter Print Document:\nprinted\n\n";
        dictSet(doc.cos.resolveDict(widget)!, "AA", cosDict({
          C: action("calculate"), V: action("validate"), F: action("format"), K: action("modify"),
          PI: action("invisible"), PV: action("visible"), PC: action("closed"), PO: action("opened"),
          Bl: action("blur"), Fo: action("focus"), U: action("up();"), D: action("down"), X: action("leave"), E: action("enter"),
        }));
        dictSet(page.pageDict, "AA", cosDict({ C: action("pageClose();"), O: action("pageOpen();") }));
      }
      expected += "Field Activated:\nclick();\n\n";
      if (comprehensive) expected += "Field Modified:\nmodify\n\nFormat Field:\nformat\n\nValidate Field:\nvalidate\n\nCalculate Field:\ncalculate\n\n";
      expected += "Page Open:\npageOpen();\n\n";
      if (comprehensive) expected += "Page Close:\npageClose();\n\n";
      expected += "Widget Annotation Activated:\nclick();\n\n";
      if (comprehensive) expected += "Widget Annotation Cursor Enter:\nenter\n\nWidget Annotation Cursor Leave:\nleave\n\nWidget Annotation Mouse Pressed:\ndown\n\n";
      expected += "Widget Annotation Mouse Released:\nup();\n\n";
      if (comprehensive) {
        expected += "Widget Annotation Focus In:\nfocus\n\nWidget Annotation Focus Out:\nblur\n\nWidget Annotation Page Open:\nopened\n\nWidget Annotation Page Close:\nclosed\n\nWidget Annotation Page Visible:\nvisible\n\nWidget Annotation Page Invisible:\ninvisible\n\n";
        dictSet(page.pageDict, "Annots", cosArray([widget,
          cosDict({ Subtype: cosName("Link"), A: click }),
          cosDict({ Subtype: cosName("Screen"), A: click, AA: cosDict({ U: named }) }),
        ]));
        expected += "Link Annotation Activated:\nclick();\n\nScreen Annotation Activated:\nclick();\n\nScreen Annotation Mouse Released:\nvar x = 1;\n\n";
      }
      const bytes = doc.save();
      const args = ["-js", "in.pdf"];
      if (!retained) {
        assert.deepEqual(inspectPdfBytes(bytes, args), { exitCode: 0, stdout: expected, stderr: "" });
        return;
      }
      const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, "/in.pdf", bytes);
      let stdout = "", stderr = "";
      const result = await createPdfinfoCommand().execute({
        command: "pdfinfo", args, cwd: "/", env: {}, fs: fs, signal: new AbortController().signal,
        stdin: { async *[Symbol.asyncIterator]() {} },
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      assert.deepEqual({ ...result, stdout, stderr }, { exitCode: 0, stdout: expected, stderr: "" });
      assert.deepEqual(await readFuseDirectory(fs, "/tmp"), []);
    });
  }
}

for (const [flags, pages, unreadableExcluded = false] of [
  [[], [1, 2, 3]], [["-f", "2", "-l", "2"], [2]], [["-f", "2"], [2, 3]],
  [["-l", "1"], [1]], [["-f", "2", "-l", "0"], [2, 3]],
  [["-f", "2", "-l", "2"], [2], true],
  [["-f", "4", "-l", "4"], []], [["-f", "3", "-l", "1"], []],
] as const) {
  it(`selects JavaScript pages across all inspection routes: ${flags.join(" ")} (unreadable excluded=${unreadableExcluded})`, async () => {
    const doc = PdfDocument.create();
    const action = (text: string) => cosDict({ S: cosName("JavaScript"), JS: cosString(text) });
    const root = doc.cos.resolveDict(doc.cos.rootRef)!;
    dictSet(root, "AA", cosDict({ WC: action("/* GLOBAL */") }));
    for (let page = 1; page <= 3; page++) {
      const dict = doc.addPage([32, 32]).pageDict;
      const pageAction = action(`/* PAGE_${page} */`);
      if (unreadableExcluded && page !== 2) dictSet(pageAction, "JS", doc.cos.allocateObject(cosStream(
        cosDict({ Filter: cosName("UnsupportedFilter") }), new Uint8Array([1, 2, 3]),
      )));
      dictSet(dict, "AA", cosDict({ O: pageAction }));
      dictSet(dict, "Annots", cosArray([cosDict({ Subtype: cosName("Link"), A: action(`/* LINK_${page} */`) })]));
    }
    const bytes = doc.save(), args = ["-js", ...flags, "in.pdf"];
    const expected = pages.length ? "Before Close Document:\n/* GLOBAL */\n\n" + pages.map(page =>
      `Page Open:\n/* PAGE_${page} */\n\nLink Annotation Activated:\n/* LINK_${page} */\n\n`).join("") : "";
    const sync = inspectPdfBytes(bytes, args);
    assert.equal(sync.exitCode, pages.length ? 0 : 99);
    assert.equal(sync.stdout, expected);
    if (pages.length) assert.equal(sync.stderr, "");
    assert.deepEqual(await runPdfinfoCli(args, new Map([["in.pdf", bytes]])), sync);
    const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, "/in.pdf", bytes);
    let stdout = "", stderr = "";
    const result = await createPdfinfoCommand().execute({
      command: "pdfinfo", args, cwd: "/", env: {}, fs, signal: new AbortController().signal,
      stdin: { async *[Symbol.asyncIterator]() {} },
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.deepEqual({ ...result, stdout, stderr }, sync);
    assert.deepEqual(await readFuseDirectory(fs, "/tmp"), []);
  });
}
