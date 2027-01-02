# Vega engine

Render Vega JSON specifications with an independent Rust engine and portable
JavaScript bindings. Grammar, expressions, data transformations, chart geometry,
SVG rendering and binary exports run in WebAssembly. The runtime uses only
first-party code and supplied data; it has no host filesystem or network access.

```js
import { renderVega } from "@poe-platform/vega-engine";

const svg = await renderVega(spec, { format: "svg", style: "handwritten" });
const png = await renderVega(spec, { format: "png", scale: 2 });
const pdf = await renderVega(spec, { format: "pdf" });
const html = await renderVega(spec, { format: "html" });
```

| Feature | Available choices |
| --- | --- |
| Output | SVG, PNG, vector PDF, offline HTML with signal controls, events and force animation |
| Presentation | Native, light, dark, forest, neutral, base, handwritten/sketch |
| Data | Inline values, local files, or HTTP(S) URLs read through an explicit callback |
| Controls | Scale, PNG PPI, seeded randomness, number and time locales, diagnostic thresholds |
| Limits | Input/output bytes, pixels, operations, items, cancellation; 512 MiB WASM memory cap |

```js
const bytes = await renderVega(spec, {
  format: "png",
  baseURL: "/charts/",
  readFile: path => virtualFilesystem.readFile(path),
  loglevel: "warn",
  onDiagnostic: message => console.warn(message),
  signal: controller.signal,
  limits: { maxPixels: 4_000_000, maxOutputBytes: 8_000_000 }
});
```

`readFile` receives an absolute local path or a resolved HTTP(S) URL, including its query.
The engine never fetches URLs itself; your callback chooses which resources to provide.
Failed loads, malformed loaded JSON, invalid format types, non-string JSON property
selectors and invalid field parse types warn and produce an empty dataset until
the URL or format is reloaded. Invalid property paths and TopoJSON selectors,
objects or arc references follow the same rule. Inline data errors and unsupported
reader shapes remain errors. Use `signal` or `checkBudget` to stop rendering; those failures, missing
capabilities and rejected images remain errors.
Literal empty values initialize an empty dataset; CSV accepts an unterminated
quoted field at EOF.

Authored encodings and configuration take precedence over style defaults.
Gallery Ink and the supplied fallback fonts keep handwriting portable. The
native style preserves Vega's presentation defaults.

Vega compatibility is under active development. Unsupported transformations,
encodings and layout options report errors. The offline viewer supports bound controls, pointer and keyboard streams,
hover, timers, throttling and debouncing. Persistent JavaScript views retain
tuple identity, shared and cyclic objects, array properties and holes, dates and regular expressions. Getter
values keep their JavaScript identity and direct mutations across renders. Bin signals expose callable
accessors evaluated by Rust, with mutable metadata and snapshot support. Use
`view.signal(name, value, {force: true})` to emit a signal change after mutating
an existing object; an ordinary setter only propagates a changed value.
Set `width` or `height` with `view.signal`, or call `view.resize().render()` to
recalculate the viewport after content changes. Animated force layouts retain
their simulation between frames. Some geographic edge
cases, force restart behavior and guide options remain incomplete.
Do not assume complete compatibility with all upstream Vega specifications.
