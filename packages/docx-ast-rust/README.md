# Word Document Writer

Give recipients a Word document they can continue editing. This writer turns a shared document tree into DOCX with supported headings, tables, numbering, links, images, and Office Math.

Use it for reports or templates that need a handoff into an editing workflow. Your application supplies structured content and receives document bytes without requiring an installed Word application, browser, or conversion service.

```mermaid
flowchart LR
    Need["Structured report content"] --> Work["Write Word parts and relationships"]
    Work --> Result["Recipient opens an editable DOCX"]
```

## Get started

```rust
let document = document_ast_rust::Document::default();
let bytes = docx_ast_rust::write_docx(&document)?;
let mut package = docx_ast_rust::to_package(&document)?;
// Inspect or modify an OOXML part before packaging it.
let body = package.parts.iter_mut().find(|part| part.name == "word/document.xml");
let bytes = package.write()?;
# Ok::<(), String>(())
```

## Usage notes

Create editable Word documents with explicit styles, heading hierarchy, tables,
numbering, links and embedded images from `document-ast-rust` content.
`math::write` converts TeX expressions into editable Office Math for
`Inline::RawOpenXml`, including scripts, sums, products, integrals, fractions and
square roots, rectangular `matrix` environments and `\left`/`\right` delimiters.
Matrix cells retain nested fractions, scripts and matrices. Unsupported commands,
unequal row lengths and malformed expressions return an error. No Word
installation, shell, browser or network service is required.

`to_package_async(document, creator)` accepts optional creator text for the core properties.
It and `write_docx_async` provide cooperative variants for hosts
that need cancellation between bounded work batches. The synchronous APIs drive
the same implementations. Body defaults follow modern Microsoft Word: regular
12-point Aptos from the document's body theme, automatic text color, 1.15 line
spacing and 8-point paragraph spacing. Headings use the Aptos Display heading
theme; code uses Courier New. The embedded OOXML theme keeps these font choices
editable in Word. Font files are resolved by the document viewer.

Vector blocks use the shared scene's canonical SVG serializer and embed the
result with Word's `asvg:svgBlip` extension. The package contains the original
vector paths, semantic text, transforms, clips, and any authored raster images;
it does not render the diagram to a bitmap. This follows Pandoc's SVG-only
packaging when no bitmap fallback is available. It requires an SVG-capable Word
viewer; older viewers have no bitmap fallback. Diagram objects are retained in
SVG, rather than separate native Word shapes. Normal document text and tables
remain editable. Scene dimensions are points and diagrams fit the page or table
cell without upscaling.

Word forbids footnote references inside footnotes. A nested `Inline::Note` returns
an unsupported error instead of producing a non-conformant package; independent
notes remain supported. Table column headers repeat; section and row headings
retain their emphasis and shading without becoming repeating rows. Merged heading
cells retain that styling through their continuation cells.

`to_package` exposes the actual Office package parts, rather than hiding them
inside an opaque download. `office-package-rust` validates names and sizes and
writes the ZIP package. Both packages use only first-party Rust dependencies.
