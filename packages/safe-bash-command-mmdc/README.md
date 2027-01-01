# mmdc

Turn an agent's written explanation of a process into a diagram people can share. `mmdc` renders supported Mermaid source to SVG, PNG, or PDF, so architecture notes, sequence descriptions, and schedules can become images without a headless browser setup.

Keep the diagram as text in the workflow and regenerate the image when the explanation changes.

```mermaid
flowchart LR
    Input["A process or architecture described in Mermaid"] --> Action["Render the supported diagram structure"]
    Action --> Result["An image to include in documentation or a report"]
```

| Task           | Use                                            |
| -------------- | ---------------------------------------------- |
| Render SVG     | `mmdc -i /diagram.mmd -o /diagram.svg`         |
| Render PDF     | `mmdc -i /diagram.mmd -o /diagram.pdf --pdfFit` |
| Render PNG     | `mmdc -i /diagram.mmd -o /diagram.png -s 2`    |
| Choose a theme | `mmdc -i /diagram.mmd -o /diagram.svg -t dark` |
| Render Markdown | `mmdc -i notes.md -o rendered.md -a images` |

## Use it in Safe Bash

With an existing Safe Bash `Shell`, register this plugin when the command is not already installed. File paths in the examples refer to that shell's virtual filesystem.

```ts
import { mmdcCommands } from "@poe-platform/safe-bash/commands/mmdc";

shell.use(mmdcCommands());
const result = await shell.exec("mmdc -i /diagram.mmd -o /diagram.svg");
console.log(result.exitCode, result.stdout);
```

## Behavior and limits

File output reports generation status on stdout. Use `-q`/`--quiet` (or SDK `quiet: true`) to suppress it. Output to `-` or `/dev/stdout` contains only the rendered image; errors remain on stderr.

Supported families include Kanban boards, flowchart, sequence, state, class, entity-relationship, pie, mindmap, Gantt, timeline, journey, Git graphs, requirements, C4, quadrant charts, XY charts, Sankey flows, block diagrams, and packet diagrams. Sequence diagrams support message autonumbering (including a start and increment), `loop`/`alt`/`opt`, `par`/`and`, `critical`/`option`, `break`, colored `rect` regions, and participant or actor creation/destruction. Flowchart SVG preserves authored `font-weight` (1–1000, `normal`, or `bold`) on node and edge labels, including class definitions; PNG and PDF select the matching regular or bold embedded face. Flowchart SVG applies authored `font-style:italic` to node and edge labels, including class definitions and `normal` overrides. Flowchart SVG preserves authored `stroke-dasharray` lengths in node styles, class definitions, and link styles, including `none` overrides. Flowchart SVG also retains `fill-opacity` on node fills and link paths, including class definitions; labels and strokes stay opaque. Flowchart SVG applies authored `opacity` to nodes and links, including class definitions and style overrides. Authored `stroke-opacity` fades node outlines and link strokes while preserving fills and labels. Authored `font-size` (pixels or unitless) resizes node and link labels, including class definitions, with matching text bounds. SVG and PDF retain vector shapes; PDF labels are selectable text with embedded fonts. PDF uses Letter paper by default, shrinking wide diagrams to the page width and paginating tall viewports. Use `-f`/`--pdfFit` (or SDK `pdfFit: true`) for a single page sized to the rendered viewport. `-s` controls PNG raster resolution only.

Flowcharts support bracket shapes and modern `A@{ shape: doc, label: "Report" }` declarations, including shape aliases. Subgraphs retain their own `direction`; as in Mermaid, a member connected outside the subgraph makes it inherit its parent direction.

Gantt `after` dependencies start at the latest referenced end; `until` dependencies end at the earliest referenced start. Both refer to previously defined task IDs. Gantt `vert` markers span the chart at their start date without taking a task row. Gantt accepts custom Day.js date formats (including time-only input), excluded weekdays and dates, included-date overrides, alternate weekends, formatted axes, and calendar tick intervals. Task durations support calendar months (`M`) and years (`y`), clipping to the last day of the destination month; lowercase `m` means minutes. Time-only dates use 1970-01-01 UTC, and schedules use UTC consistently. `inclusiveEndDates` includes the final calendar day of explicit end dates; duration-based tasks keep their specified duration. Fractional day and week durations round to the nearest whole day (weeks are converted to days first); hours and minutes retain sub-day precision. `todayMarker off` is supported; clock-dependent today markers remain unsupported. Mindmap `:::classes` and `::icon(...)` annotations attach to the preceding node and survive in SVG as classes and `data-icon` metadata; external icon fonts are not loaded and icon glyphs are not drawn.

Radar charts (`radar` and `radar-beta`) show clockwise labeled axes, closed curves, positional or named-axis values, scale bounds, legends and circular or polygon grids. Recorded acceptance and rendering references target Mermaid 13.0.0; curves use local straight segments rather than upstream smoothing. Architecture (`architecture` or `architecture-beta`) supports services, nested groups, junctions, named connection sides, arrowheads, edge labels, and `{group}` boundary connections, checked against Mermaid 13.0.0. Built-in icon names appear as schematic shapes and captions; text icons retain their text. External icon packs and alignment directives are unsupported. Layout and icon geometry are local, not upstream pixel matches.

Info diagrams (`info`, optionally followed by `showInfo`) display `v13.0.0`, the targeted Mermaid compatibility version. Accessibility titles and descriptions are retained; display titles are hidden, matching recorded Mermaid 13.0.0 behavior. Requirements retain typed relationships; C4 retains elements and boundaries; charts position numeric data on their axes; Sankey flows use proportional edge widths; blocks retain columns, spans, spaces, and nesting. Kanban boards retain indented column/card membership, quoted labels, tickets, assignees, and priority colors, with recorded Mermaid 13.0.0 examples; their local layout does not reproduce upstream geometry. Kanban icon/class annotations and other metadata keys are not supported. Packet diagrams accept `packet` and `packet-beta`, contiguous `0-7: "Header"` ranges, single-bit fields, and relative `+8: "Payload"` sizes. Fields retain labels and bit numbers across 32-bit rows. Packet syntax and visible content are checked against recorded Mermaid 13.0.0 examples; geometry uses the local renderer. More than 10,000 rows fails with `E_LIMIT` instead of truncating data; configured node, work, memory, and output limits also apply.

PNG and PDF use embedded font subsets covering Latin, Greek, and selected symbols. A missing glyph (including CJK and emoji) fails with `E_UNSUPPORTED`, identifies its Unicode code point, and leaves the output untouched. Use SVG for those labels: it preserves the original text for the viewer's fonts, with an estimated one-em width for unavailable glyphs. The SDK's `getGlyphOutline` returns `undefined` when a glyph is unavailable.

Markdown input (`.md` or `.markdown`) renders each Mermaid fence to a numbered image. Markdown output replaces those fences with relative image links and preserves the surrounding text. Images default to SVG; use `-e png` or `-e pdf` to change the format and `-a`/`--artefacts` to select an existing image directory. An image output path acts as a naming template (`diagram.svg` produces `diagram-1.svg`, `diagram-2.svg`, …). Markdown input cannot write to stdout. All diagrams share the invocation's resource limits; each image is published atomically, and a later failure can leave earlier images in place while preserving the Markdown output.

Use `-c config.json`, the SDK's `mermaidConfig`, YAML frontmatter `config`, or an `init` directive for configuration. File/SDK values deep-merge over source metadata; explicit CLI viewport, scale, and background options take precedence. Host palette overrides and resource limits remain authoritative. Unsupported keys and invalid values fail with `E_CONFIG`, including in source metadata.

| Configuration | Controls |
| --- | --- |
| `flowchart` | `nodeSpacing`, `rankSpacing`, `wrappingWidth`, `diagramPadding` |
| `sequence` | `actorMargin`, `width`, `height`, `messageMargin`, `mirrorActors`, `showSequenceNumbers`, `actorFontSize`, `messageFontSize`, `noteFontSize` |
| `gantt` | `barHeight`, `barGap`, `topPadding`, `leftPadding`, `fontSize` |
| Typography | `fontFamily`, `fontSize` (number or `"20px"`), also under `themeVariables`; PNG/PDF retain their embedded fonts |
| `themeVariables` | Primary colors, text, lines, background, notes, `secondaryColor`, `secondaryTextColor`, `tertiaryColor`, `clusterBkg`, `clusterBorder`, `edgeLabelBackground`, `actorBkg`, `actorBorder`, `actorTextColor`, `actorLineColor`, `signalColor`, `signalTextColor`, `activationBkgColor` |

For example, `{"sequence":{"mirrorActors":false,"actorMargin":120,"showSequenceNumbers":true}}` hides footer actors, increases actor spacing, and numbers messages. Actor dimensions are minimums so labels still fit. Gantt bars retain their dates as spacing changes; compact rows omit supplementary schedule captions when the gap cannot fit them. Theme variables map to the renderer's shared palette, so text and surface overrides can affect multiple elements.

Treemaps (`treemap` and `treemap-beta`) render quoted sections and leaves, nested by indentation, with nonnegative decimal values after `:` or `,`. Rectangle areas follow sibling values; section totals and labels remain visible, and zero values take no area. The recorded reference targets Mermaid 13.0.0 acceptance and visible content; local slice-and-dice geometry is independent. Treemap class styling is not supported. The deterministic renderer has its own layouts and palettes, not browser Mermaid's exact CSS or viewport behavior. Unsupported diagram families, external CSS, icon packs, and Puppeteer options fail explicitly. URL links remain static; callback declarations do not run JavaScript. Node/edge, pixel, work, and memory limits bound rendering. Commands reserve owned input, diagram structures, and rendered buffers against the caller’s shared `memoryBudget`, using conservative estimates for JavaScript structures and SVG text. Reservations remain live through publication and are released on success, failure, or cancellation; Markdown releases each image before rendering the next. Async SDK render helpers cooperate with cancellation.

SVG render options and host command settings accept an optional `drawingStyle: { styleSvg(svg: string): string }`. The synchronous hook receives the completed SVG once; output limits count its returned UTF-8 bytes. A render option overrides the host setting. Omitting it preserves the original output. PNG and PDF do not invoke this SVG hook.

See [Safe Bash](../safe-bash/README.md) for shell setup, filesystem choices, and command composition.
