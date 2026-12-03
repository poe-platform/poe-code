import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  layoutMermaid,
  parseMermaid,
  renderMermaidPng,
  renderMermaidSvg,
  verifySceneGeometry
} from "./index.js";

export const STATE_FIXTURES: Record<string, string> = {
  "state-composite-direct-transitions": `stateDiagram-v2
    [*] --> Idle
    Idle --> Processing : enqueue(job)
    state Processing {
      [*] --> Fetching
      Fetching : Fetch payload from queue
      Fetching --> CheckPayload : payload ready
      state CheckPayload <<choice>>
      CheckPayload --> Executing : valid schema
      Executing --> Verifying : output complete
    }
    Processing --> Completed : verified
    Processing --> Failed : timeout / error
    Failed --> Idle : retry_backoff
    Completed --> [*]
  `,

  "state-v2-start-end": `stateDiagram-v2
    [*] --> Idle
    state "Queued Job" as Queued
    state "Active Execution" as Running
    state "Completed" as Done
    Idle --> Queued : submit()
    Queued --> Running : dispatch()
    Running --> Done : exit(0)
    Done --> [*]
  `,
  "state-composite-nested": `stateDiagram-v2
    [*] --> Initializing
    state "Worker Lifecycle" as Lifecycle {
      state "Sandbox Ready" as Ready
      state "Executing Command" as Busy
      Ready --> Busy : exec(argv)
      Busy --> Ready : stdout closed
    }
    Initializing --> Ready : mount VFS
    Busy --> Terminated : SIGTERM
    Terminated --> [*]
  `,
  "state-cycles-notes": `stateDiagram-v2
    [*] --> Connecting
    state "Connected Session" as Connected
    state "Backoff Retry" as Retry
    Connecting --> Connected : TLS Handshake OK
    Connecting --> Retry : Timeout
    Retry --> Connecting : Backoff Elapsed
    Connected --> [*] : Graceful Close
    note right of Connected : Subpixel verified session
    note left of Retry : Exponential jitter window
  `
};

describe("stateDiagram-v2 parser, layout, and geometry invariants", () => {
  for (const [name, source] of Object.entries(STATE_FIXTURES)) {
    it(`parses, lays out, and satisfies all geometric invariants for ${name}`, () => {
      const doc = parseMermaid(source);
      assert.equal(doc.family, "state");
      for (const g of doc.groups) {
        assert.equal(doc.nodes.some((n) => n.id === g.id), false, `Composite state ${g.id} must not have a duplicate orphan leaf node`);
      }
      for (const mode of ["light", "dark"] as const) {
        const scene = layoutMermaid(doc, { theme: mode });
        const check = verifySceneGeometry(scene);
        assert.equal(
          check.ok,
          true,
          `Geometry violations for ${name} (${mode}): ${check.violations.join("; ")}`
        );
        const svgRes = renderMermaidSvg(source, { theme: mode });
        assert.ok(svgRes.svg.includes("<svg"));
        const pngRes = renderMermaidPng(source, { theme: mode, scale: 2 });
        assert.ok(pngRes.png.byteLength > 100);
      }
    });
  }
});

it("centers short, wrapped and multiline state note text inside its card", () => {
  for (const text of ["OK", "A longer note that wraps across several lines within its card", "First\\n\\nLast"]) {
    for (const secondaryFontSize of [13, 18]) {
      const scene = layoutMermaid(parseMermaid(`stateDiagram-v2\n A --> B\n note right of B : ${text}`), {
        theme: { secondaryFontSize, wrappingWidth: 120 }
      });
      const note = scene.notes[0]!;
      for (const line of note.lines) {
        const center = line.align === "center" ? line.x : line.x + line.width / 2;
        assert.equal(center, note.x + note.width / 2);
      }
      const first = note.lines[0]!;
      const last = note.lines.at(-1)!;
      const top = first.y - first.fontSize * 0.8;
      const bottom = last.y + last.fontSize * 0.2;
      assert.ok(Math.abs((top + bottom) / 2 - (note.y + note.height / 2)) < 1e-9);
    }
  }
});
