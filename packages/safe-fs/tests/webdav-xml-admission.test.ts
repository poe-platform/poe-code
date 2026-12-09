import { statFusePath, readFuseDirectory } from '@poe-code/safe-fs/core';
import { describe, expect, it } from "vitest";
import { createWebDavFuseFileSystem } from "../src/fs/webdav/webdav.js";
import { parseXml, XmlResponseLimitError } from "../src/fs/webdav/xml.js";
import { multistatus, resource, xmlResponse } from "./migration/fs/webdav/mock.js";

function remote(xml: string, maxEntries = 10_000, maxXmlBytes = 2 * 1024 * 1024, maxNodes = Infinity) {
  return createWebDavFuseFileSystem({
    baseUrl: "https://example.invalid/dav/", maxEntries, maxXmlBytes, xmlLimits: { maxNodes },
    fetch: async () => xmlResponse(xml),
  });
}

describe("WebDAV XML allocation admission", () => {
  for (const encoding of ["UTF-8", "UTF-16LE", "UTF-16BE"] as const) {
    for (const declaration of ["UTF-8", "UTF-16", "UTF-16LE", "UTF-16BE", "ISO-8859-1"]) {
      it(`${encoding} bytes validate the ${declaration} XML declaration`, async () => {
        const xml = multistatus(resource("/dav/", true)).replace('encoding="utf-8"', `encoding="${declaration}"`);
        const bytes = Buffer.from(xml, encoding === "UTF-8" ? "utf8" : "utf16le");
        if (encoding === "UTF-16BE") bytes.swap16();
        const fs = createWebDavFuseFileSystem({
          baseUrl: "https://example.invalid/dav/",
          fetch: async () => new Response(bytes, { status: 207 }),
        });
        if (declaration === encoding || declaration === "UTF-16" && encoding !== "UTF-8") {
          await expect(statFusePath(fs, "/")).resolves.toMatchObject({ type: "directory" });
        } else {
          await expect(statFusePath(fs, "/")).rejects.toMatchObject({ code: "EIO" });
        }
      });
    }
  }

  it("admits ignored elements below the XML structure budgets", async () => {
    const count = 480;
    const xml = multistatus(resource("/dav/", true), "<x/>".repeat(count));
    const result = statFusePath(remote(xml, undefined, undefined, 512), "/");
    await expect(result).resolves.toMatchObject({ type: "directory" });
  });

  it("rejects ignored elements beyond the XML node budget", async () => {
    await expect(statFusePath(remote(multistatus(resource("/dav/", true), "<x/>".repeat(510)), undefined, undefined, 512), "/"))
      .rejects.toMatchObject({ code: "EFBIG" });
  });

  // The root namespace declaration consumes one attribute; sibling scopes do not accumulate.
  it.each([9_999, 10_000])("does not impose an implicit attribute boundary with %s ignored attributes", async count => {
    const xml = multistatus(resource("/dav/", true), '<x a=""/>'.repeat(count));
    const result = statFusePath(remote(xml), "/");
    await expect(result).resolves.toMatchObject({ type: "directory" });
  });

  it("refuses the excess DAV response before parsing its malformed descendants", async () => {
    const xml = multistatus(resource("/dav/", true), "<z:response><broken></z:response>");
    await expect(readFuseDirectory(remote(xml, 1), "/")).rejects.toMatchObject({
      code: "EFBIG", syscall: "PROPFIND", path: "",
    });
  });

  it("preserves the existing complete-response overflow error profile", async () => {
    const fs = (maxEntries: number) => createWebDavFuseFileSystem({
      baseUrl: "https://example.invalid/dav/", maxEntries,
      fetch: async (_url, options) => xmlResponse(multistatus(resource("/dav/", true),
        new Headers(options?.headers).get("Depth") === "1" ? resource("/dav/child") : "")),
    });
    await expect(readFuseDirectory(fs(1), "/")).rejects.toMatchObject({
      code: "EFBIG", syscall: "PROPFIND", path: "", message: expect.stringContaining("response exceeds entry limit"),
    });
    await expect(readFuseDirectory(fs(2), "/")).resolves.toMatchObject([{ name: new TextEncoder().encode("child"), type: "file", nextOffset: 1n }]);
  });

  it("retains the independent response-byte limit", async () => {
    const xml = multistatus(resource("/dav/", true));
    const bytes = new TextEncoder().encode(xml).byteLength;
    await expect(statFusePath(remote(xml, 1, bytes), "/")).resolves.toMatchObject({ type: "directory" });
    await expect(statFusePath(remote(xml, 1, bytes - 1), "/")).rejects.toMatchObject({ code: "EFBIG" });
  });

  it.each([false, null, 0, ""])("preserves caller cancellation before XML admission: %j", async reason => {
    const caller = new AbortController();
    const fs = createWebDavFuseFileSystem({
      baseUrl: "https://example.invalid/dav/", maxEntries: 1,
      fetch: async () => {
        caller.abort(reason);
        return xmlResponse(multistatus(resource("/dav/", true), "<z:response><broken></z:response>"));
      },
    });
    await expect(readFuseDirectory(fs, "/", { signal: caller.signal })).rejects.toBe(reason);
  });

  it("applies the same entry admission to UTF-16 XML", async () => {
    const xml = multistatus(resource("/dav/", true), "<z:response><broken></z:response>").replace('encoding="utf-8"', 'encoding="UTF-16"');
    const fs = createWebDavFuseFileSystem({
      baseUrl: "https://example.invalid/dav/", maxEntries: 1,
      fetch: async () => new Response(Buffer.from(xml, "utf16le"), { status: 207 }),
    });
    await expect(readFuseDirectory(fs, "/")).rejects.toMatchObject({ code: "EFBIG" });
  });
});

describe("direct DAV response admission", () => {
  it("counts self-closing and ordinary direct responses before their descendants", () => {
    expect(() => parseXml('<multistatus xmlns="DAV:"><response/><response><broken></response></multistatus>', { maxResponses: 1 }))
      .toThrow(XmlResponseLimitError);
    expect(parseXml('<multistatus xmlns="DAV:"><response/><response/></multistatus>', { maxResponses: 2 }).children).toHaveLength(2);
    expect(parseXml('<multistatus xmlns="DAV:"><response/><response/></multistatus>').children).toHaveLength(2);
  });

  it("counts expanded DAV names, not foreign names, nested responses, or non-multistatus roots", () => {
    const xml = '<d:multistatus xmlns:d="DAV:" xmlns:f="urn:foreign">'
      + '<f:response/><d:wrapper><d:response/><d:response/></d:wrapper>'
      + '<response xmlns="DAV:"><d:response/></response></d:multistatus>';
    expect(parseXml(xml, { maxResponses: 1 }).children).toHaveLength(3);
    expect(parseXml('<r xmlns="DAV:"><response/><response/></r>', { maxResponses: 1 }).children).toHaveLength(2);
    expect(parseXml('<multistatus><response/><response/></multistatus>', { maxResponses: 1 }).children).toHaveLength(2);
    expect(() => parseXml('<d:multistatus xmlns:d="DAV:"><d:response/><x:response xmlns:x="DAV:"/></d:multistatus>', { maxResponses: 1 }))
      .toThrow(XmlResponseLimitError);
  });

  it.each([0, -1, 1.5, -Infinity, NaN, Number.MAX_SAFE_INTEGER + 1])("rejects invalid response limit %s", maxResponses => {
    expect(() => parseXml("<root/>", { maxResponses })).toThrow(RangeError);
  });

  it("retains malformed XML errors before the excess response has been identified", () => {
    expect(() => parseXml('<multistatus xmlns="DAV:"><response><bad></response><response/></multistatus>', { maxResponses: 1 }))
      .toThrow("mismatched closing tag");
    expect(() => parseXml('<multistatus xmlns="DAV:"><response/><x:response/></multistatus>', { maxResponses: 1 }))
      .toThrow("unbound element prefix");
  });
});
