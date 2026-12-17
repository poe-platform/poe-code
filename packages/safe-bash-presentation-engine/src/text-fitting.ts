import { fitFormattedText } from "./text-fitting-layout.js";
import { paragraphPropertiesMerge } from "./text-paragraphs.js";
import type { BinaryInput } from "./contracts.js";
import { OfficeError } from "./errors.js";
import { bestFitText, type FontMetricsHandle } from "./font-metrics.js";
import { loadShared } from "./masters.js";
import { SelectionError, type SelectionContext } from "./selectors.js";
import {
  readTextBodies,
  validateTextReadingOptions,
  type ReadPresentationTextOptions
} from "./text-reading.js";
import { applyFrameFormatting, readFrameFormatting } from "./text-frames.js";
import { runPropertiesMerge } from "./text-runs.js";
import { parseXmlPart, type XmlElement, type XmlPart } from "./xml.js";

export interface TextFitOptions {
  readonly metrics: FontMetricsHandle;
  readonly fontFamily?: string;
  readonly maxSize?: number;
  readonly minSize?: number;
  readonly bold?: boolean;
  readonly italic?: boolean;
  readonly marginLeft?: number;
  readonly marginRight?: number;
  readonly marginTop?: number;
  readonly marginBottom?: number;
  readonly wrap?: boolean;
  readonly lineSpacing?: number;
}
export type ModelTextFitOptions = Omit<
  TextFitOptions,
  "metrics" | "fontFamily" | "maxSize" | "bold" | "italic"
>;
export interface FitTextFramesOptions extends TextFitOptions, ReadPresentationTextOptions {
  readonly cell?: { readonly row: number; readonly column: number };
  readonly all?: boolean;
  readonly allowEmpty?: boolean;
}
function unsupported(): never {
  throw new OfficeError(
    "unsupported-edit",
    "Text fitting requires supplied matching metrics and valid local frame extents.",
    "validate-intent"
  );
}
export function validateTextFitOptions(options: FitTextFramesOptions): void {
  if (
    !options ||
    typeof options !== "object" ||
    ![Object.prototype, null].includes(Object.getPrototypeOf(options))
  )
    throw new OfficeError("invalid-value", "Invalid text fit options.", "usage");
  const allowed = [
    "metrics",
    "fontFamily",
    "maxSize",
    "minSize",
    "bold",
    "italic",
    "marginLeft",
    "marginRight",
    "marginTop",
    "marginBottom",
    "wrap",
    "lineSpacing",
    "scope",
    "select",
    "shape",
    "all",
    "allowEmpty",
    "cell"
  ];
  if (
    Reflect.ownKeys(options).some(
      (k) =>
        typeof k !== "string" ||
        !allowed.includes(k) ||
        !Object.hasOwn(Object.getOwnPropertyDescriptor(options, k)!, "value")
    )
  )
    throw new OfficeError("invalid-value", "Invalid text fit options.", "usage");
  if (
    options.cell !== undefined &&
    (!options.cell ||
      typeof options.cell !== "object" ||
      ![Object.prototype, null].includes(Object.getPrototypeOf(options.cell)) ||
      Reflect.ownKeys(options.cell).some(
        (key) =>
          typeof key !== "string" ||
          !["row", "column"].includes(key) ||
          !Object.hasOwn(Object.getOwnPropertyDescriptor(options.cell, key)!, "value")
      ) ||
      ![options.cell.row, options.cell.column].every((n) => Number.isSafeInteger(n) && n >= 0))
  )
    throw new SelectionError("invalid-selection");
  if (!options.metrics) unsupported();
  for (const key of ["fontFamily", "maxSize", "minSize", "bold", "italic", "lineSpacing"] as const)
    if (options[key] === null)
      throw new OfficeError("invalid-value", "Invalid text fit options.", "usage");
  if ((options.maxSize ?? 18) > 4000)
    throw new OfficeError("invalid-value", "Text fit sizes must not exceed 4000 points.", "usage");
  for (const key of ["all", "allowEmpty", "wrap"] as const)
    if (options[key] !== undefined && typeof options[key] !== "boolean")
      throw new OfficeError("invalid-value", "Invalid text fit options.", "usage");
  for (const key of ["marginLeft", "marginRight", "marginTop", "marginBottom"] as const)
    if (
      options[key] !== undefined &&
      (typeof options[key] !== "number" ||
        !Number.isFinite(options[key]) ||
        options[key] < 0 ||
        options[key] > 2147483647 / 12700)
    )
      throw new OfficeError("invalid-value", "Invalid text fit margins.", "usage");
  validateTextReadingOptions({
    ...(options.scope === undefined ? {} : { scope: options.scope }),
    ...(options.select === undefined ? {} : { select: options.select }),
    ...(options.shape === undefined ? {} : { shape: options.shape })
  });
  bestFitText(options.metrics, "", {
    family: options.fontFamily ?? "Calibri",
    bold: options.bold ?? false,
    italic: options.italic ?? false,
    maxSize: options.maxSize ?? 18,
    minSize: options.minSize ?? 1,
    width: 0,
    height: 0,
    wrap: options.wrap ?? true,
    lineSpacing: options.lineSpacing ?? 1
  });
}
export function fitFrameXml(xml: XmlPart, options: TextFitOptions, width: number, height: number) {
  validateTextFitOptions(options);
  if (
    ![width, height].every(
      (v) => typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= 1000000000
    )
  )
    throw new OfficeError("invalid-value", "Invalid text frame extents.", "usage");
  const formatting = readFrameFormatting(xml.root);
  const ns = xml.root.name.namespace.includes("purl.oclc.org")
    ? "http://purl.oclc.org/ooxml/drawingml/main"
    : "http://schemas.openxmlformats.org/drawingml/2006/main";
  const name = (localName: string) => ({ namespace: ns, localName });
  const margins = {
    marginLeft: options.marginLeft ?? formatting.marginLeft ?? 7.2,
    marginRight: options.marginRight ?? formatting.marginRight ?? 7.2,
    marginTop: options.marginTop ?? formatting.marginTop ?? 3.6,
    marginBottom: options.marginBottom ?? formatting.marginBottom ?? 3.6
  };
  for (const key of Object.keys(margins) as (keyof typeof margins)[])
    margins[key] = Math.round(margins[key] * 12700) / 12700;
  if (Object.values(margins).some((v) => v < 0)) unsupported();
  const family = options.fontFamily ?? "Calibri",
    bold = options.bold ?? false,
    italic = options.italic ?? false;
  const lineSpacing = Math.round((options.lineSpacing ?? 1) * 100000) / 100000;
  if (
    width < margins.marginLeft + margins.marginRight ||
    height < margins.marginTop + margins.marginBottom
  )
    unsupported();
  const size = fitFormattedText(
    xml,
    options.lineSpacing === undefined ? options : { ...options, lineSpacing },
    width - margins.marginLeft - margins.marginRight,
    height - margins.marginTop - margins.marginBottom
  );
  if (size === null)
    throw new OfficeError(
      "unsupported-edit",
      "Text does not fit within the supplied size bounds.",
      "validate-intent"
    );
  let result = applyFrameFormatting(xml, xml.root, {
    ...margins,
    wrap: options.wrap ?? true,
    autofit: "none"
  });
  const paragraphIndexes = result.root.children.flatMap((p, i) =>
    p.name.namespace === ns && p.name.localName === "p" ? [i] : []
  );
  for (const index of paragraphIndexes) {
    if (
      !result.root.children[index]!.children.some(
        (n) => n.name.namespace === ns && n.name.localName === "pPr"
      )
    )
      result = result.spliceChildren(result.root.children[index]!, 0, 0, [`<pPr xmlns="${ns}"/>`]);
    if (
      !result.root.children[index]!.children.some(
        (n) => n.name.namespace === ns && n.name.localName === "endParaRPr"
      )
    )
      result = result.spliceChildren(
        result.root.children[index]!,
        result.root.children[index]!.children.length,
        0,
        [`<endParaRPr xmlns="${ns}"/>`]
      );
    result = result.merge(result.root.children[index]!, {
      children: {
        sequence: ["pPr", "endParaRPr"].map(name),
        remove: [],
        upsert: [
          {
            name: name("pPr"),
            merge: paragraphPropertiesMerge(
              options.lineSpacing === undefined
                ? {}
                : {
                    lineSpacing: { unit: "multiple", value: lineSpacing }
                  },
              ns
            )
          },
          {
            name: name("endParaRPr"),
            merge: runPropertiesMerge({ font: family, size, bold, italic }, ns)
          }
        ]
      }
    });
    const paragraph = result.root.children[index]!;
    for (const [childIndex, child] of paragraph.children.entries()) {
      if (child.name.namespace !== ns || !["r", "fld", "br"].includes(child.name.localName))
        continue;
      result = result.merge(result.root.children[index]!.children[childIndex]!, {
        children: {
          sequence: ["rPr", "pPr", "t"].map(name),
          remove: [],
          upsert: [
            {
              name: name("rPr"),
              merge: runPropertiesMerge({ font: family, size, bold, italic }, ns)
            }
          ]
        }
      });
    }
  }
  return { xml: result, size };
}

export async function fitTextFrames(
  input: BinaryInput,
  options: FitTextFramesOptions,
  context: SelectionContext
) {
  validateTextFitOptions(options);
  if (!options.all && options.select === undefined && options.shape === undefined)
    throw new SelectionError("missing-selection");
  const state = await loadShared(input, context);
  const bodies = (
    await readTextBodies(
      state.source,
      {
        ...(options.scope === undefined ? {} : { scope: options.scope }),
        ...(options.select === undefined ? {} : { select: options.select }),
        ...(options.shape === undefined ? {} : { shape: options.shape })
      },
      context
    ).catch((error) => {
      if (error instanceof SelectionError && error.code === "missing-selection") return [];
      throw error;
    })
  ).filter(
    (b) =>
      options.cell === undefined ||
      (b.segment.cell?.row === options.cell.row && b.segment.cell.column === options.cell.column)
  );
  if (!bodies.length && !options.allowEmpty) throw new SelectionError("missing-selection");
  if (bodies.length > 1 && !options.all) throw new SelectionError("ambiguous-selection");
  const documents = new Map<string, XmlPart>();
  const sizes: number[] = [];
  const locations = [];
  for (const body of bodies) {
    context.signal?.throwIfAborted();
    const path: number[] = [];
    function locate(node: XmlElement): boolean {
      if (node === body.node) return true;
      for (const [i, child] of node.children.entries()) {
        path.push(i);
        if (locate(child)) return true;
        path.pop();
      }
      return false;
    }
    if (!locate(body.document.root)) unsupported();
    const parentPath = path.slice(0, -1);
    const parent = parentPath.reduce((n, i) => n.children[i]!, body.document.root);
    const attribute = (node: XmlElement | undefined, key: string) =>
      node?.attributes.find((a) => !a.name.namespace && a.name.localName === key)?.value;
    const child = (node: XmlElement | undefined, key: string) =>
      node?.children.find(
        (n) => n.name.namespace === node.name.namespace && n.name.localName === key
      );
    const dimension = (node: XmlElement | undefined, key: string) => {
      const raw = attribute(node, key);
      if (!raw || [...raw].some((c) => c < "0" || c > "9") || !Number.isSafeInteger(Number(raw)))
        unsupported();
      return Number(raw) / 12700;
    };
    let width: number, height: number;
    let fitOptions: TextFitOptions = options;
    if (body.segment.cell) {
      const { row, column } = body.segment.cell;
      if (
        ["hMerge", "vMerge"].some((key) => ["1", "true"].includes(attribute(parent, key) ?? ""))
      ) {
        if (options.cell) throw new SelectionError("invalid-selection");
        continue;
      }
      const table = path.slice(0, -3).reduce((n, i) => n.children[i]!, body.document.root);
      const rows = table.children.filter(
        (n) => n.name.namespace === table.name.namespace && n.name.localName === "tr"
      );
      const grid =
        child(table, "tblGrid")?.children.filter(
          (n) => n.name.namespace === table.name.namespace && n.name.localName === "gridCol"
        ) ?? [];
      const span = (key: string, remaining: number) => {
        const raw = attribute(parent, key) ?? "1";
        const n = Number(raw);
        if (
          ![...raw].every((c) => c >= "0" && c <= "9") ||
          !Number.isSafeInteger(n) ||
          n < 1 ||
          n > remaining
        )
          unsupported();
        return n;
      };
      width = grid
        .slice(column, column + span("gridSpan", grid.length - column))
        .reduce((sum, n) => sum + dimension(n, "w"), 0);
      height = rows
        .slice(row, row + span("rowSpan", rows.length - row))
        .reduce((sum, n) => sum + dimension(n, "h"), 0);
      const props = child(parent, "tcPr");
      fitOptions = { ...options };
      for (const [key, xmlKey, fallback] of [
        ["marginLeft", "marL", 7.2],
        ["marginRight", "marR", 7.2],
        ["marginTop", "marT", 3.6],
        ["marginBottom", "marB", 3.6]
      ] as const) {
        fitOptions = {
          ...fitOptions,
          [key]:
            options[key] ??
            (attribute(props, xmlKey) === undefined ? fallback : dimension(props, xmlKey))
        };
      }
    } else {
      const shapeNs = parent.name.namespace;
      const props = child(parent, "spPr");
      const transform = props?.children.find(
        (n) =>
          n.name.localName === "xfrm" &&
          n.name.namespace ===
            (shapeNs.includes("purl.oclc.org")
              ? "http://purl.oclc.org/ooxml/drawingml/main"
              : "http://schemas.openxmlformats.org/drawingml/2006/main")
      );
      const extent = child(transform, "ext");
      width = dimension(extent, "cx");
      height = dimension(extent, "cy");
    }
    let document = documents.get(body.part) ?? body.document;
    const node = path.reduce((n, i) => n.children[i]!, document.root);
    const standalone = parseXmlPart(
      new TextEncoder().encode(document.markup(node, true)),
      context.xmlLimits
    );
    const fitted = fitFrameXml(standalone, fitOptions, width, height);
    document = document.spliceChildren(
      parentPath.reduce((n, i) => n.children[i]!, document.root),
      path.at(-1)!,
      1,
      [new TextDecoder().decode(fitted.xml.bytes())]
    );
    if (body.segment.cell) {
      const cell = parentPath.reduce((n, i) => n.children[i]!, document.root);
      const attributes = (
        [
          ["marginLeft", "marL"],
          ["marginRight", "marR"],
          ["marginTop", "marT"],
          ["marginBottom", "marB"]
        ] as const
      ).flatMap(([key, localName]) =>
        options[key] === undefined
          ? []
          : [
              {
                namespace: "",
                localName,
                value: String(Math.round(options[key]! * 12700))
              }
            ]
      );
      if (attributes.length)
        document = document.merge(cell, {
          children: {
            sequence: ["txBody", "tcPr"].map((localName) => ({
              namespace: cell.name.namespace,
              localName
            })),
            upsert: [
              { name: { namespace: cell.name.namespace, localName: "tcPr" }, merge: { attributes } }
            ]
          }
        });
    }
    documents.set(body.part, document);
    sizes.push(fitted.size);
    locations.push(body.segment.location);
  }
  for (const [part, document] of documents) state.save(part, document);
  return {
    bytes: bodies.length ? (await state.finish(state.main, [])).bytes : state.source,
    affected: sizes.length,
    locations,
    sizes
  };
}
