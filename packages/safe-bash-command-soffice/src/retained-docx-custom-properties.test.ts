import assert from "node:assert/strict";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {docxCustomProperties} from "./retained-docx-custom-properties.js";

const encoder = new TextEncoder();
for (const cancel of [false, true]) it(`streams custom string escapes across pages with bounded chunks${cancel ? " and cancellation" : ""}`, async () => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), scratch = new Set<unknown>();
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {const entry = await backing.createAnonymous!(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof backing.release>) {scratch.delete(args[1]); return backing.release(...args);}
  };
  const context = {fs, cwd: "/", env: {}, signal: controller.signal}, storage = new PagedStorage(context);
  // Move each escape, protected underscore and escaped surrogate pair across every page split.
  const rows = Array.from({length: 43}, (_, index) => {
    const padding = "a".repeat(16384 - index);
    return {input: padding + "_xD83D__xDE80__x005F_x0041__x000d_\n_x0041_", value: padding + "🚀_x0041_\r\nA"};
  });
  rows.push(
    {input: "a".repeat(16383) + "🚀名é\uFEFF", value: "a".repeat(16383) + "🚀名é\uFEFF"},
    {input: "_xFEFF__x0041__xZZZZ__X0041__x123_ _x00", value: "\uFEFFA_xZZZZ__X0041__x123_ _x00"},
    {input: "&#95;x0041_<![CDATA[_x005]]><![CDATA[F_x0041_]]>", value: "A_x0041_"},
    {input: "", value: ""}
  );
  const markup = '<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/custom-properties" xmlns:v="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes">'
    + rows.map((row, index) => `<property name="_x0041_ ${index}"><v:lpwstr>${row.input}</v:lpwstr></property>`).join("") + '</Properties>';
  const bytes = encoder.encode(markup), source = {position: storage.allocate(bytes.length), size: bytes.length};
  const failure = new Error("cancel custom string"), decoder = new TextDecoder("utf-8", {ignoreBOM: true});
  try {
    for (let at = 0; at < bytes.length; at += 16384) await storage.write(source.position + at, bytes.subarray(at, at + 16384));
    let index = 0, chunks = 0;
    const consume = async () => {
      for await (const property of docxCustomProperties(storage, source, context)) {
        let name = "", value = "";
        for await (const bytes of property.name) name += decoder.decode(bytes, {stream: true});
        name += decoder.decode();
        assert.equal(name, `_x0041_ ${index}`);
        assert.equal(property.type, "string");
        assert.notEqual(typeof property.value, "string");
        if (typeof property.value === "string") throw new Error("Expected streamed string");
        for await (const bytes of property.value) {
          assert.ok(bytes.length <= 16384);
          value += decoder.decode(bytes, {stream: true});
          chunks++;
          if (cancel) {assert.equal(chunks, 1); controller.abort(failure);}
        }
        value += decoder.decode();
        assert.equal(value, rows[index++]!.value);
      }
    };
    if (cancel) {await assert.rejects(consume(), {code: "cancelled"}); assert.equal(chunks, 1);}
    else {await consume(); assert.equal(index, rows.length); assert.ok(chunks > rows.length);}
  } finally {
    await storage.close();
    assert.equal(scratch.size, 0);
    assert.deepEqual(await readFuseDirectory(backing, "/"), []);
    await backing.destroy();
  }
});
