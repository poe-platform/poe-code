import { describe, expect, it, vi } from "vitest";
import { createFormatRegistry, coreFormats, readDocument, writeDocument } from "./index.js";
import type { Document, ReaderCapability } from "./index.js";
const document: Document = { blocks: [], metadata: {}, resources: [] };

describe("declarative format registry", () => {
  it("resolves directional aliases and rejects deferred/case-sensitive names", () => {
    const registry = createFormatRegistry(coreFormats);
    expect(registry.parse("html", "write").descriptor.name).toBe("html5");
    expect(registry.capabilities.find((item) => item.name === "html")?.write.allowed).toBe(true);
    expect(registry.parse("html", "read").descriptor.name).toBe("html");
    expect(registry.resolve("html5", "read").reader).toBe(registry.resolve("html", "read").reader);
    expect(registry.capabilities.find((item) => item.name === "html5")?.read.available).toBe(true);
    for (const name of ["HTML", "unknown"])
      expect(() => registry.parse(name, "read")).toThrowError(
        expect.objectContaining({ code: "E_FORMAT" })
      );
  });
  it("keeps disabled extensions explicit and gives enables precedence", () => {
    const registry = createFormatRegistry(coreFormats);
    expect(
      registry.parse("gfm+pipe_tables-pipe_tables-strikeout-strikeout", "read").extensions
    ).toEqual({ autolink_bare_uris: true, pipe_tables: true, raw_html: true, strikeout: false, task_lists: true, gfm_auto_identifiers: true });
    for (const name of ["gfm+", "gfm--strikeout", "gfm+unknown"])
      expect(() => registry.parse(name, "read")).toThrowError(
        expect.objectContaining({ code: "E_EXTENSION" })
      );
    expect(() => registry.parse("unknown+pipe_tables", "read")).toThrowError(
      expect.objectContaining({ code: "E_FORMAT" })
    );
  });
  it("rejects name/alias collisions in each direction but permits directional aliases", () => {
    const format = coreFormats.find((item) => item.name === "commonmark")!;
    for (const duplicate of [format, { ...format, name: "new", aliases: { read: ["commonmark"] } }])
      expect(() => createFormatRegistry([...coreFormats, duplicate])).toThrowError();
  });
  it("derives deterministic lists and suffixes, with built-in Office directions", () => {
    const read = vi.fn(async () => document);
    const registry = createFormatRegistry([...coreFormats].reverse(), {
      reader: { format: "docx", read }
    });
    expect(registry.list("read")).toEqual(expect.arrayContaining(["commonmark", "commonmark_x", "csv", "docx", "epub", "gfm", "html", "html5", "json", "latex", "markdown", "markdown_github", "markdown_mmd", "markdown_phpextra", "markdown_strict", "md", "odt", "pdf", "pptx", "rst", "rtf", "tsv", "xlsx"]));
    expect(registry.list("write")).toEqual(expect.arrayContaining(["commonmark", "commonmark_x", "docx", "epub", "epub3", "gfm", "html", "html5", "json", "latex", "markdown", "markdown_github", "markdown_mmd", "markdown_phpextra", "markdown_strict", "md", "odt", "pdf", "plain", "pptx", "rst", "rtf"]));
    for (const direction of ["read", "write"] as const)
      expect(registry.list(direction)).toEqual([...new Set(registry.list(direction))].sort());
    expect(registry.infer("file.md", "read")).toBe("markdown");
    expect(registry.infer("file.html", "write")).toBe("html5");
    expect(() => registry.infer("file.txt", "read")).toThrowError();
    expect(registry.listExtensions("gfm")).toEqual([
      "+autolink_bare_uris",
      "+pipe_tables",
      "+raw_html",
      "+strikeout",
      "+task_lists",
      "+gfm_auto_identifiers"
    ]);
    expect(() => registry.parse("xlsx", "write")).toThrowError();
  });
  it("dispatches injected capabilities with canonical selections and toggles", async () => {
    const read = vi.fn<ReaderCapability["read"]>(async () => document);
    await readDocument(
      { bytes: new Uint8Array() },
      { from: "gfm-task_lists" },
      { reader: { format: "gfm", read } }
    );
    expect(read.mock.calls[0]?.[2]).toMatchObject({ extensions: { task_lists: false } });
    const write = vi.fn(async () => ({ kind: "text" as const, text: "" }));
    await writeDocument(document, { to: "html" }, { writer: { format: "html5", write } });
    expect(write).toHaveBeenCalledOnce();
  });
  it("new modules drive lookup, inference, validation and availability together", () => {
    const format = coreFormats.find((item) => item.name === "commonmark")!;
    const registry = createFormatRegistry([
      {
        ...format,
        name: "custom",
        aliases: {},
        writer: {format: "custom", write: async () => ({kind: "text", text: ""})},
        suffixes: ["custom"],
        reader: { format: "custom", read: async () => document }
      }
    ]);
    expect(registry.list("read")).toEqual(["custom"]);
    expect(registry.infer("a.custom", "read")).toBe("custom");
    expect(registry.resolve("custom", "read").reader).toBeDefined();
    expect(() => registry.validateOptions("custom", "write", ["numberSections"])).toThrowError();
  });
  it("does not infer extensionless names or directory suffixes", () => {
    const registry = createFormatRegistry();
    for (const path of ["md", "folder.md/file", "file."])
      expect(() => registry.infer(path, "read")).toThrowError(
        expect.objectContaining({ code: "E_FORMAT" })
      );
  });
  it("inspects output-only extension sets and rejects invalid descriptor bindings", () => {
    expect(createFormatRegistry().listExtensions("pdf")).toEqual([]);
    const descriptor = coreFormats.find((item) => item.name === "commonmark")!;
    expect(() =>
      createFormatRegistry([
        { ...descriptor, reader: { format: "docx", read: async () => document } }
      ])
    ).toThrowError();
  });
});

it("supports Markdown aliases and inferred suffixes in both directions", () => {
  const registry = createFormatRegistry(coreFormats);
  for (const direction of ["read", "write"] as const) {
    for (const alias of ["markdown", "markdown_strict", "markdown_github", "md", "commonmark_x"])
      expect(["commonmark", "gfm"]).toContain(registry.resolve(alias, direction).descriptor.name);
    for (const suffix of ["markdown", "mkd", "mdown", "mdwn"])
      expect(["commonmark", "markdown"]).toContain(registry.infer(`doc.${suffix}`, direction));
  }
});

it("infers Pandoc Markdown defaults while retaining explicit GFM suffixes", () => {
  const registry = createFormatRegistry();
  for (const direction of ["read", "write"] as const) {
    for (const suffix of ["md", "markdown", "MD"]) {
      const format = registry.infer(`input.${suffix}`, direction);
      expect(format).toBe("markdown");
      expect(registry.resolve(format, direction)).toEqual(registry.resolve("markdown", direction));
    }
    expect(registry.infer("input.gfm", direction)).toBe("gfm");
  }
});
