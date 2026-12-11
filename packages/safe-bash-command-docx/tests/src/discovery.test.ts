import { describe, expect, it } from "vitest";
import metadata from "../../package.json" with { type: "json" };
import {
  type DocxHelpData,
  getDocxDiscovery,
  type DocxCapabilitiesData,
  type DocxSchemaData
} from "../../src/discovery.js";
import { parseDocxArguments } from "../../src/command.js";
import { DocumentBudget } from "safe-bash-docx-engine/budget";
import { CancellationError, ResourceLimitError } from "safe-bash-docx-engine/archive";
import { docxCommonOptions, docxOperationSchemas } from "safe-bash-docx-engine/operation-schema";
import { getDocxOperationSchema } from "safe-bash-docx-engine/operation-json-schema";
import { validateDocxBatch } from "../../src/command.js";

const discover = (...words: string[]) =>
  getDocxDiscovery(parseDocxArguments(words.map((word) => new TextEncoder().encode(word))));
it("distinguishes whole-cell assignment from formatting-preserving text replacement", () => {
  const help = discover("help", "tables", "set")!.human;
  expect(help).toContain("--text replaces the whole cell content");
  expect(help).toContain("resets paragraph/run formatting");
  expect(help).toContain("Cell properties and merge spans remain");
  expect(help).toContain("Admitted native nested tables are removed");
  expect(help).toContain("Fields, opaque content and other unsafe structures still reject");
  expect(help).toContain("docx text replace INPUT --table 1 --cell A1 --find Corner --with Revised --all");
  expect(help).toContain("preserve existing paragraph/run formatting");
  expect(help).not.toContain("Fields, nested tables and opaque content reject");
});

it("advertises bounded equation fragments independently of full math models", () => {
  expect(discover("capabilities")!.data).toMatchObject({
    features: expect.arrayContaining([
      expect.objectContaining({
        id: "F39",
        level: "edit",
        subsets: expect.arrayContaining([
          expect.objectContaining({ name: "physical-equation-inventory", level: "read" }),
          expect.objectContaining({ name: "bounded-equation-fragments", level: "edit" })
        ])
      })
    ])
  });
  for (const operation of ["equations.list", "equations.add", "equations.replace"]) {
    expect(discover("help", "--operation", operation)!.human).toContain("unsupported");
    expect(discover("help", "--operation", operation)!.human).not.toContain("--scope");
  }
});
it("publishes factory wire fields that admit only byte blobs and finite image contexts", () => {
  const prefix = "model.image.image.Image";
  const schema = getDocxOperationSchema(`${prefix}.from_blob.call`, "batch");
  expect(schema.properties?.blob?.anyOf?.[0]).toMatchObject({
    type: "object",
    properties: { kind: { const: "bytes" } }
  });
  for (const name of ["from_blob", "from_file"]) {
    const context = getDocxOperationSchema(`${prefix}.${name}.call`, "batch").properties?.context?.anyOf?.[0];
    expect(Object.keys(context?.properties ?? {})).toEqual(["vfs", "limits", "timestamp", "author", "fonts"]);
    expect(context?.additionalProperties).toBe(false);
  }
  expect(() =>
    validateDocxBatch({
      version: 1,
      operations: [
        {
          operation: `${prefix}.from_blob.call`,
          arguments: { blob: { kind: "vfs", path: "/Map.PNG", capability: "command" } }
        }
      ]
    })
  ).toThrow();
  expect(() =>
    validateDocxBatch({
      version: 1,
      operations: [
        {
          operation: `${prefix}.from_blob.call`,
          arguments: { blob: { kind: "bytes", base64: "AA==" }, context: { author: "Harbor" } }
        }
      ]
    })
  ).not.toThrow();
});
it("enforces canonical base64 pad bits in published image blob schemas", () => {
  const encoded = getDocxOperationSchema("model.image.image.Image.from_blob.call", "batch")
    .properties?.blob?.anyOf?.[0]?.properties?.base64;
  expect(encoded?.pattern).toBeTypeOf("string");
  const pattern = new RegExp(encoded!.pattern!);
  for (const value of ["", "AA==", "AQ==", "AAA=", "AAE=", "AAAA"])
    expect(pattern.test(value)).toBe(true);
  for (const value of ["AB==", "AAF=", "AA=", "AAAA=", "A A=", "AA\n=="])
    expect(pattern.test(value)).toBe(false);
});
it("advertises standalone immutable Image routes independently of document style handles", () => {
  const ids = Object.keys(docxOperationSchemas).filter((id) =>
    id.startsWith("model.image.image.Image.")
  );
  expect(ids).toHaveLength(14);
  for (const id of ids) {
    expect(discover("schema", "--operation", id)!.data).toMatchObject({
      operations: [{ id, support: "read", featureIds: ["F32"] }]
    });
    expect(JSON.stringify(discover("help", "--operation", id))).toContain("immutable Image");
  }
  expect(discover("capabilities")!.data).toMatchObject({
    features: expect.arrayContaining([
      expect.objectContaining({
        id: "F32",
        level: "edit",
        subsets: expect.arrayContaining([
          expect.objectContaining({ name: "inline-png-jpeg-insertion", level: "edit" }),
          expect.objectContaining({ name: "standalone-image-values", level: "read" })
        ])
      })
    ])
  });
});
it("includes native repeat inventories in the sole controls list feature profile", () => {
  expect(discover("schema", "--operation", "controls.list")!.data).toMatchObject({
    operations: [{ featureIds: ["F28", "F29"] }]
  });
});
it("advertises only bounded native control repetition and complete binding synchronization", () => {
  for (const operation of ["controls.repeat", "controls.bind"]) {
    const schema = discover("schema", "--operation", operation)!.data;
    expect(schema).toMatchObject({
      operations: [
        {
          id: operation,
          support: "edit",
          featureIds: ["F29"],
          result: { oneOf: [{ properties: { affected: { type: "integer" } } }, {}] }
        }
      ]
    });
  }
  expect(discover("capabilities")!.data).toMatchObject({
    features: expect.arrayContaining([
      {
        id: "F29",
        operationIds: Object.entries(docxOperationSchemas).filter(([, declaration]) => declaration.featureIds.includes("F29")).map(([id]) => id),
        level: "edit",
        subsets: expect.arrayContaining([
          expect.objectContaining({ name: "native-repetition", level: "edit" }),
          expect.objectContaining({ name: "binding-synchronization", level: "edit" })
        ]),
        detected: null
      }
    ])
  });
  expect(Object.keys(docxOperationSchemas)).not.toContain("model.controls.repeat");
});

describe("document discovery", () => {
  it("applies output ceilings to SDK discovery before returning data", () => {
    expect(() =>
      getDocxDiscovery(
        { operation: "schema", inputs: [], options: {} },
        new DocumentBudget({ serializedOutput: 1 })
      )
    ).toThrow(ResourceLimitError);
    expect(() => discover("capabilities", "--limit", "serializedOutput=1")).toThrow(
      ResourceLimitError
    );
  });
  it("retains cancellation when parsed help is passed to SDK discovery", () => {
    const controller = new AbortController();
    const invocation = parseDocxArguments(
      ["text", "replace", "--help"].map((word) => new TextEncoder().encode(word)),
      new DocumentBudget({}, controller.signal)
    );
    controller.abort();
    expect(() => getDocxDiscovery(invocation)).toThrow(CancellationError);
  });
  it("gets the utility version from its actual package metadata", () => {
    expect(discover("version")?.data).toEqual({
      name: "docx",
      version: metadata.version,
      schemaVersion: 1
    });
    expect(discover("--version")?.human).toBe(`docx ${metadata.version}\n`);
  });

  it("lists all declared discovery paths and generates options from declarations", () => {
    const root = discover("help")!;
    expect(root.data).toMatchObject({ name: "docx" });
    expect((root.data as DocxHelpData).paths.flatMap((item) => item.operationIds)).toEqual(
      Object.keys(docxOperationSchemas)
    );
    expect(root.human).toContain("Implemented commands");
    expect(root.human).toContain("docx create");
    const detail = discover("text", "replace", "--help")!;
    expect(detail.human).toContain("Replace literal paragraph text");
    const declaration = docxOperationSchemas["text.replace"]!;
    for (const field of [...declaration.commonOptions, ...Object.keys(declaration.fields)]) {
      const flag = [...field]
        .map((c) => (c >= "A" && c <= "Z" ? "-" + c.toLowerCase() : c))
        .join("");
      expect(detail.human).toContain(`--${flag}`);
      const type = declaration.fields[field]?.type ?? docxCommonOptions[field]!.type;
      expect(detail.human).toContain(type);
    }
    expect(detail.human).toContain("--first | --all | --occurrence");
    expect(detail.human).toContain("--output PATH | --in-place | --dry-run");
  });

  it("uses the same declared input schema and explicitly rejects planned result claims", () => {
    const schema = discover("schema", "text", "replace")!;
    expect(schema.data).toMatchObject({
      schemaVersion: 1,
      operations: [
        {
          id: "text.replace",
          path: ["text", "replace"],
          input: getDocxOperationSchema("text.replace"),
          result: {
            oneOf: [
              { properties: { ok: { const: true }, affected: { type: "integer", minimum: 0 } } },
              { properties: { ok: { const: false }, data: { type: "null" } } }
            ]
          },
          support: "edit"
        }
      ]
    });
    const root = discover("schema")!.data as {
      operations: readonly { id: string; result: unknown }[];
    };
    expect(root.operations.map((item) => item.id)).toEqual(Object.keys(docxOperationSchemas));
    expect(discover("schema", "images", "replace")!.data).toMatchObject({
      operations: [
        {
          support: "edit",
          featureIds: ["F32", "F35"],
          result: {
            oneOf: [
              { properties: { ok: { const: true } } },
              { properties: { ok: { const: false } } }
            ]
          }
        }
      ]
    });
    expect(root.operations.find((item) => item.id === "version")!.result).toMatchObject({
      oneOf: [
        {
          properties: {
            version: { const: 1 },
            operation: { const: "version" },
            data: { properties: { version: { type: "string" } } }
          }
        },
        { properties: { ok: { const: false }, data: { type: "null" }, errors: { minItems: 1 } } }
      ]
    });
  });

  it("reports public model support consistently in schema and help", () => {
    const schema = discover("schema")!.data as DocxSchemaData;
    expect(
      schema.operations.find((item) => item.id === "model.table._Cell.text.get")
    ).toMatchObject({ support: "read" });
    const id = "model.document.Document.save.call";
    expect(id).toBeTruthy();
    const result = discover("help", "batch", "--operation", id)!;
    expect(result.human).toContain(id);
    expect(result.human).not.toContain("not implemented");
    expect(discover("schema", "batch", "--operation", id)!.data).toMatchObject({
      operations: [{ id, path: ["batch"], support: "edit" }]
    });
  });

  it("reports declared format features for implemented live model operations", () => {
    expect(
      discover("schema", "batch", "--operation", "model.table._Cell.text.get")!.data
    ).toMatchObject({ operations: [{ support: "read", featureIds: ["F19", "F20"] }] });
    expect(
      discover("schema", "batch", "--operation", "model.section._Header.add_paragraph.call")!.data
    ).toMatchObject({ operations: [{ support: "edit", featureIds: ["F16", "F17"] }] });
  });
  it("keeps utility help consistent with implemented table and hyperlink models", () => {
    expect(discover("help", "tables", "merge")!.human).not.toContain(
      "Live table model operations remain pending"
    );
    expect(discover("help", "links", "list")!.human).not.toContain(
      "live hyperlink model remain pending"
    );
  });

  it("reports conservative host support and effective limits without document claims", () => {
    const budget = new DocumentBudget({ compressedInput: 1234 });
    const result = getDocxDiscovery(
      { operation: "capabilities", inputs: [], options: {} },
      budget
    )!;
    expect(result.data).toMatchObject({
      features: expect.arrayContaining(
        [
          { id: "F48", level: "read" },
          { id: "F47", level: "edit" },
          { id: "F46", level: "edit" },
          { id: "F45", level: "edit" },
          { id: "F44", level: "edit" },
          { id: "F43", level: "edit" },
          { id: "F40", level: "preserve" },
          { id: "F39", level: "edit" },
          { id: "F38", level: "read" },
          { id: "F37", level: "read" },
          { id: "F36", level: "edit" },
          { id: "F32", level: "edit" },
          { id: "F31", level: "read" },
          { id: "F33", level: "edit" },
          { id: "F34", level: "read" },
          { id: "F35", level: "edit" },
          { id: "F30", level: "edit" },
          { id: "F28", level: "edit" },
          { id: "F29", level: "edit" },
          { id: "F26", level: "edit" },
          { id: "F27", level: "read" },
          { id: "F25", level: "edit" },
          { id: "F24", level: "edit" },
          { id: "F23", level: "edit" },
          { id: "F22", level: "edit" },
          { id: "F21", level: "edit" },
          { id: "F20", level: "edit" },
          { id: "F19", level: "edit" },
          { id: "F18", level: "edit" },
          { id: "F17", level: "edit" },
          { id: "F16", level: "edit" },
          { id: "F41", level: "preserve" },
          { id: "F42", level: "read" },
          { id: "F15", level: "edit" },
          { id: "F14", level: "edit" },
          { id: "F13", level: "edit" },
          { id: "F12", level: "edit" },
          { id: "F11", level: "edit" },
          { id: "F06", level: "read" },
          { id: "F49", level: "read" },
          { id: "F08", level: "read" },
          { id: "F09", level: "read" },
          { id: "F07", level: "edit" },
          { id: "F10", level: "edit" }
        ].map((item) => expect.objectContaining(item))
      ),
      host: { read: false, atomicReplace: false, transactions: false, binaryStdout: true }
    });
    expect((result.data as { limits: readonly unknown[] }).limits).toContainEqual({
      name: "compressedInput",
      ceiling: 1234
    });
    expect(result.human).toContain("No input inspected; feature presence is unknown");
    expect(discover("capabilities", "report.docx")).toBeUndefined();
    expect(discover("text", "report.docx")).toBeUndefined();
  });
});
it("advertises inspection and validation as read-only implemented operations", () => {
  for (const id of ["inspect", "validate"]) {
    expect(discover("schema", id)?.data).toMatchObject({ operations: [{ id, support: "read" }] });
    expect(discover("help", id)?.human).not.toContain("not implemented");
  }
});
it("declares bounded diagram and separately qualified opaque graphics capability subsets", () => {
  const data = getDocxDiscovery({ operation: "capabilities", inputs: [], options: {} })!
    .data as DocxCapabilitiesData;
  const feature = data.features.find((item) => item.id === "F38");
  expect(feature).toMatchObject({
    level: "read",
    detected: null,
    subsets: expect.arrayContaining([
      expect.objectContaining({ name: "physical-diagram-inventory", level: "read" }),
      expect.objectContaining({ name: "opaque-graphics-preservation", level: "preserve" })
    ])
  });
});

it.each(["add", "replace"])(
  "equation %s help advertises only its declared token selection",
  (operation) => {
    const human = discover("equations", operation, "--help")!.human;
    expect(human).toContain("--select");
    expect(human).not.toContain("or simple selectors");
    expect(human).toContain("Selection: --select TOKEN.");
  }
);
it.each([
  ["text", "replace"],
  ["paragraphs", "set"],
  ["shapes", "set"]
])("preserves the selector choice guide for declared simple selectors in %s %s", (...path) => {
  expect(discover(...path, "--help")!.human).toContain(
    "Use either --select TOKEN or simple selectors; do not combine them."
  );
});
