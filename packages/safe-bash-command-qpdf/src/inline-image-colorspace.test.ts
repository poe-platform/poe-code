import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments } from "safe-bash-contracts";
import { PdfDocument, cosArray, cosDict, cosName, cosNumber, cosStream, cosString, dictDelete, dictGet, dictSet } from "@poe-code/pdf-ast";
import { createQpdfCommand, runQpdfCliSync } from "./index.js";

for (const route of ["buffered", "retained"]) {
  for (const mode of ["named", "indirect", "inherited", "form", "form-inherited", "filtered", "device", "device-full", "named-device", "skip"]) {
    it(`materializes inline image color spaces (${route}, ${mode})`, async () => {
      const doc = PdfDocument.create(), page = doc.addPage([80, 80]), untouched = doc.addPage([80, 80]);
      const samples = Uint8Array.of(0, 1, 2, 3);
      const palette = Uint8Array.from(Buffer.from("ff000000ff000000ffffff00", "hex"));
      const indexed = cosArray([cosName("Indexed"), cosName("DeviceRGB"), cosNumber(3), cosString(palette)]);
      const colorSpaces = doc.cos.allocateObject(cosDict({ Palette: mode === "indirect" ? doc.cos.allocateObject(indexed) : mode === "named-device" ? cosName("DeviceGray") : indexed, DeviceGray: indexed }));
      const resources = doc.cos.allocateObject(cosDict({ ColorSpace: colorSpaces }));
      dictSet(page.dict, "Resources", resources);
      dictSet(untouched.dict, "Resources", resources);
      const content = Buffer.concat([
        Buffer.from(`q 60 0 0 60 10 10 cm BI /W 2 /H 2 /BPC 8 /CS /${mode === "device" ? "G" : mode === "device-full" ? "DeviceGray" : "Palette"}${mode === "filtered" ? " /F /AHx" : ""} ID `),
        mode === "filtered" ? Buffer.from("00010203>") : samples,
        Buffer.from(" EI Q"),
      ]);
      if (mode.startsWith("form")) {
        const formDict = cosDict({ Type: cosName("XObject"), Subtype: cosName("Form"), BBox: cosArray([0, 0, 80, 80].map(value => cosNumber(value))) });
        if (mode === "form") {
          dictSet(formDict, "Resources", resources);
          // The same name in the caller must not override the Form's palette.
          dictSet(page.dict, "Resources", cosDict({ ColorSpace: cosDict({ Palette: cosName("DeviceGray") }) }));
        }
        dictSet(page.getResourcesDict(), "XObject", cosDict({ Form: doc.cos.allocateObject(cosStream(content, { dict: formDict })) }));
        page.setRawContentStream(Buffer.from("/Form Do"));
      } else {
        page.setRawContentStream(content);
        if (mode === "inherited") {
          dictSet(doc.cos.resolveDict(dictGet(page.dict, "Parent"))!, "Resources", resources);
          dictDelete(page.dict, "Resources");
        }
      }
      const input = doc.save();
      const args = ["in.pdf", "--externalize-inline-images", `--ii-min-bytes=${mode === "skip" ? 1024 : 0}`, "--stream-data=preserve", "--decode-level=none", "out.pdf"];
      let bytes: Uint8Array;
      if (route === "buffered") {
        const files = new Map([["in.pdf", input]]);
        const result = runQpdfCliSync(args, files);
        assert.equal(result.exitCode, 0, result.stderr);
        assert.deepEqual(files.get("in.pdf"), input);
        bytes = files.get("out.pdf")!;
      } else {
        const fs = createMemoryFuseFileSystem();
        await mkdirFusePath(fs, "/scratch");
        await writeFuseFile(fs, "/in.pdf", input);
        const carrier = createCommandArguments(args), errors: Uint8Array[] = [];
        const result = await createQpdfCommand().execute({
          command: "qpdf", args: carrier.args, argumentValues: carrier, cwd: "/", env: { TMPDIR: "/scratch" }, fs,
          signal: new AbortController().signal, stdin: (async function* () {})(),
          stdout: { async write() {} }, stderr: { async write(chunk) { errors.push(chunk); } },
        });
        assert.equal(result.exitCode, 0, Buffer.concat(errors).toString());
        assert.deepEqual(await readFuseFile(fs, "/in.pdf"), input);
        assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
        bytes = await readFuseFile(fs, "/out.pdf");
      }
      const output = PdfDocument.load(bytes);
      let owner = output.getPages()[0]!.getResourcesDict();
      if (mode.startsWith("form")) {
        const form = output.cos.resolve(dictGet(output.cos.resolveDict(dictGet(owner, "XObject"))!, "Form"));
        assert.ok(form?.kind === "stream");
        owner = output.cos.resolveDict(dictGet(form.dict, "Resources"))!;
      }
      const xobjects = output.cos.resolveDict(dictGet(owner, "XObject"));
      if (mode === "skip") {
        assert.equal(xobjects, undefined);
        return;
      }
      const images = xobjects!.entries.map(entry => output.cos.resolve(entry.value)).filter(node => {
        if (node?.kind !== "stream") return false;
        const subtype = dictGet(node.dict, "Subtype");
        return subtype?.kind === "name" && subtype.decoded === "Image";
      });
      assert.equal(images.length, 1);
      const image = images[0]!;
      assert.ok(image.kind === "stream");
      const colorSpace = output.cos.resolve(dictGet(image.dict, "ColorSpace"));
      if (mode === "device" || mode === "device-full" || mode === "named-device") assert.equal(colorSpace?.kind === "name" && colorSpace.decoded, "DeviceGray");
      else {
        assert.ok(colorSpace?.kind === "array", "external images must carry their resolved palette");
        assert.equal(colorSpace.items[0]?.kind === "name" && colorSpace.items[0].decoded, "Indexed");
        assert.equal(colorSpace.items[1]?.kind === "name" && colorSpace.items[1].decoded, "DeviceRGB");
        assert.equal(colorSpace.items[2]?.kind === "number" && colorSpace.items[2].value, 3);
        assert.ok(colorSpace.items[3]?.kind === "string");
        assert.deepEqual(colorSpace.items[3].bytes, palette);
      }
      assert.deepEqual(output.cos.decodeStream(image).slice(0, 4), samples);
      if (mode === "filtered") {
        const filter = dictGet(image.dict, "Filter");
        assert.equal(filter?.kind === "name" && filter.decoded, "ASCIIHexDecode");
        assert.deepEqual(image.rawBytes, new Uint8Array(Buffer.from("00010203>")));
      }
      const otherResources = output.getPages()[1]!.getResourcesDict();
      const otherImages = output.cos.resolveDict(dictGet(otherResources, "XObject"));
      assert.ok(!otherImages?.entries.some(entry => entry.key.decoded.startsWith("ImExt")));
    });
  }
}
