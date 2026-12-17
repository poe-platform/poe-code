import { parseXml, type XmlElement } from "@poe-code/safe-fs/xml";
import { createStoredZipArchive, readZipArchiveEntries } from "@poe-code/office-package/zip-sync";
import { escapeHtmlText } from "./html-escape.js";

export interface EditableSlide { readonly title: string; readonly bullets: readonly string[] }

export function readOdpSlides(bytes: Uint8Array, signal: AbortSignal): EditableSlide[] {
  const content = readZipArchiveEntries(bytes).get("content.xml");
  if (!content) throw new Error("Invalid ODP: missing content.xml");
  const root = parseXml(new TextDecoder().decode(content));
  function* elements(node: XmlElement): Generator<XmlElement> {
    signal.throwIfAborted();
    yield node;
    for (const child of node.children) yield* elements(child);
  }
  function text(node: XmlElement): string {
    if (node.localName === "s") {
      const count = Number(node.attributes.find(attr => attr.localName === "c")?.value ?? 1);
      if (!Number.isSafeInteger(count) || count < 1 || count > 16384) throw new Error("ODP text space count exceeds limit");
      return " ".repeat(count);
    }
    if (node.localName === "tab") return "\t";
    if (node.localName === "line-break") return "\n";
    return node.content.map(part => part.kind === "element" ? text(part) : part.kind === "text" || part.kind === "cdata" ? part.text : "").join("");
  }
  return [...elements(root)].filter(node => node.localName === "page").map(page => {
    const nodes = [...elements(page)];
    if (nodes.some(node => ["image", "object", "object-ole", "table", "custom-shape", "plugin"].includes(node.localName)))
      throw new Error("Editable presentation export supports text slides; embedded objects are unsupported");
    const paragraphs = nodes.filter(node => node.localName === "p" || node.localName === "h").map(text);
    return { title: paragraphs[0] ?? "", bullets: paragraphs.slice(1) };
  });
}

export async function writeEditableSlides(slides: readonly EditableSlide[], format: "pptx" | "odp", signal: AbortSignal): Promise<Uint8Array> {
  signal.throwIfAborted();
  if (format === "pptx") {
    const result = await (await import("safe-bash-command-pandoc")).writeDocument({ metadata: {}, resources: [], blocks: slides.flatMap(slide => [
      { t: "Header" as const, c: [1, ["", [], []], [{ t: "Str", c: slide.title }]] as const },
      ...slide.bullets.map(text => ({ t: "Para" as const, c: [{ t: "Str" as const, c: text }] }))
    ]) }, { to: "pptx" }, { signal });
    if (result.kind !== "binary") throw new Error("PPTX writer did not return a package");
    return result.bytes;
  }
  const encode = (value: string) => new TextEncoder().encode(value);
  const mime = "application/vnd.oasis.opendocument.presentation";
  const namespaces = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:draw="urn:oasis:names:tc:opendocument:xmlns:drawing:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:svg="urn:oasis:names:tc:opendocument:xmlns:svg-compatible:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"';
  const text = (value: string) => escapeHtmlText(value).replaceAll("  ", " <text:s/>").replaceAll("\t", "<text:tab/>").replaceAll("\n", "<text:line-break/>");
  const pages = slides.map((slide, index) => {
    signal.throwIfAborted();
    return `<draw:page draw:name="Slide ${index + 1}" draw:master-page-name="Default"><draw:frame draw:style-name="TextBox" svg:x="1cm" svg:y="1cm" svg:width="26cm" svg:height="18cm"><draw:text-box><text:h text:style-name="Title" text:outline-level="1">${text(slide.title)}</text:h>${slide.bullets.map(value => `<text:p text:style-name="Body">${text(value)}</text:p>`).join("")}</draw:text-box></draw:frame></draw:page>`;
  });
  return createStoredZipArchive({ mimetype: encode(mime),
    "content.xml": encode(`<?xml version="1.0" encoding="UTF-8"?><office:document-content ${namespaces} office:version="1.2"><office:automatic-styles><style:style style:name="TextBox" style:family="graphic"><style:graphic-properties draw:fill="none" draw:stroke="none"/></style:style><style:style style:name="Title" style:family="paragraph"><style:text-properties fo:font-size="32pt" fo:font-weight="bold"/></style:style><style:style style:name="Body" style:family="paragraph"><style:paragraph-properties fo:margin-top="0.5cm"/><style:text-properties fo:font-size="20pt"/></style:style></office:automatic-styles><office:body><office:presentation>${pages.join("")}</office:presentation></office:body></office:document-content>`),
    "styles.xml": encode(`<?xml version="1.0" encoding="UTF-8"?><office:document-styles ${namespaces} office:version="1.2"><office:automatic-styles><style:page-layout style:name="Page"><style:page-layout-properties fo:page-width="28cm" fo:page-height="21cm" style:print-orientation="landscape"/></style:page-layout></office:automatic-styles><office:master-styles><style:master-page style:name="Default" style:page-layout-name="Page"/></office:master-styles></office:document-styles>`),
    "META-INF/manifest.xml": encode(`<manifest:manifest xmlns:manifest="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0" manifest:version="1.2"><manifest:file-entry manifest:full-path="/" manifest:media-type="${mime}"/><manifest:file-entry manifest:full-path="content.xml" manifest:media-type="text/xml"/><manifest:file-entry manifest:full-path="styles.xml" manifest:media-type="text/xml"/></manifest:manifest>`)
  });
}
