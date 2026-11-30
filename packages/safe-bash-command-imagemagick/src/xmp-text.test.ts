import { expect, it } from "vitest";
import { encodeImage } from "@poe-code/image-ast/portable";
import { runIdentifyCliSync } from "./index.js";

function identify(xml: string) {
  const png = encodeImage({ width: 1, height: 1, data: new Uint8Array(4), format: "png", space: "srgb", channels: 4,
    depth: "uchar", density: 72, hasAlpha: true, xmp: new TextEncoder().encode(xml) }, { format: "png" }).data;
  return runIdentifyCliSync(["-ping", "-format", "%[xmp:CreateDate]|%[XMP:CreatorTool]", "/input.png"], new Map([["/input.png", png]]));
}
it.each([
  '<root xmlns:p="http://ns.adobe.com/xap/1.0/" p:CreateDate="2026-05-15" p:CreatorTool="HDR &amp; Frame"/>',
  '<root xmlns:p="http://ns.adobe.com/xap/1.0/"><p:CreateDate>2026-05-15</p:CreateDate><p:CreatorTool><![CDATA[HDR & Frame]]></p:CreatorTool></root>'
])("reads namespace-qualified XMP attributes and elements: %s", xml => {
  expect(identify(xml)).toEqual({ exitCode: 0, stdout: "2026-05-15|HDR & Frame", stderr: "" });
});
it.each([
  '<root xmlns:xmp="urn:unrelated" xmp:CreateDate="wrong" xmp:CreatorTool="wrong"/>',
  '<root xmlns:xmp="http://ns.adobe.com/xap/1.0/" xmp:CreateDate="partial">',
  '<!DOCTYPE root [<!ENTITY test SYSTEM "file:///private">]><root xmlns:xmp="http://ns.adobe.com/xap/1.0/" xmp:CreateDate="&test;"/>'
])("ignores invalid or unrelated XML: %s", xml => {
  const result = identify(xml);
  expect(result.exitCode).toBe(0);
  expect(result.stdout).toBe("|");
  expect(result.stderr).toContain("unknown image property");
});
