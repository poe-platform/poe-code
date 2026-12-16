import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { layoutMermaid, parseMermaid, renderMermaidSvg } from "./index.js";

// Reference: https://mermaid.js.org/syntax/sequenceDiagram.html
// Message numbering, parallel/critical/break regions, background highlighting,
// and actor creation/destruction examples. Layout follows this package's palette.
describe("sequence control statements", () => {
  it("numbers messages, including empty/self messages, without counting notes", () => {
    const source = `sequenceDiagram
      autonumber 10 5
      A->>B: hello
      Note over B: wait
      B->>B:
      B-->>A: done`;
    const scene = layoutMermaid(parseMermaid(source));
    assert.deepEqual(scene.edges.map(edge => edge.labelPill?.lines.map(line => line.text).join("\n")),
      ["10: hello", "15", "20: done"]);
    assert.ok(renderMermaidSvg(source).svg.includes("10: hello"));
    assert.ok(renderMermaidSvg("sequenceDiagram\nautonumber\nA->>B: hi").svg.includes("1: hi"));
    assert.equal(parseMermaid("sequenceDiagram\nA->>B: hello").edges[0]?.label, "hello");
  });

  for (const [keyword, branch] of [["par", "and"], ["critical", "option"], ["alt", "else"]]) {
    it(`renders ${keyword} branches and nested blocks`, () => {
      const source = `sequenceDiagram
        ${keyword} first
          A->>B: request
          loop retry
            B->>B: work
          end
        ${branch} second
          B-->>A: response
        end`;
      const scene = layoutMermaid(parseMermaid(source));
      const outer = scene.groups.find(group => group.label.text.startsWith(keyword!.toUpperCase()))!;
      assert.ok(outer);
      assert.equal(outer.sectionDividers?.[0]?.label?.text, "[second]");
      const inner = scene.groups.find(group => group.parentId === outer.id)!;
      assert.ok(inner.y > outer.y && inner.y + inner.height < outer.y + outer.height);
      assert.ok(renderMermaidSvg(source).svg.includes(`${keyword!.toUpperCase()}  [first]`));
    });
  }

  it("renders break regions and nested colored rectangles without color labels", () => {
    const source = `sequenceDiagram
      rect rgb(191, 223, 255)
        break failed
          A->>B: stop
        end
        rect rgba(0, 255, 0, .2)
          B-->>A: done
        end
      end`;
    const scene = layoutMermaid(parseMermaid(source));
    const background = scene.groups.find(group => group.fill === "rgb(191, 223, 255)")!;
    assert.ok(background);
    assert.equal(background.headerHeight, 0);
    assert.equal(background.label.text, "");
    assert.ok(scene.groups.some(group => group.fill === "rgba(0, 255, 0, .2)"));
    assert.ok(renderMermaidSvg(source).svg.includes("BREAK  [failed]"));
  });

  it("shows empty regions and branches", () => {
    const scene = layoutMermaid(parseMermaid("sequenceDiagram\nparticipant A\npar first\nand second\nend\ncritical guard\nend"));
    assert.equal(scene.groups.length, 2);
    assert.equal(scene.groups[0]?.sectionDividers?.[0]?.label?.text, "[second]");
    assert.ok(scene.groups.every(group => group.height > 0 && Number.isFinite(group.width)));
  });

  it("keeps empty regions finite without declared participants", () => {
    const scene = layoutMermaid(parseMermaid("sequenceDiagram\npar work\nend"));
    assert.ok(scene.groups.every(group => [group.x, group.y, group.width, group.height].every(Number.isFinite)));
  });

  it("ends outstanding activations when the participant is destroyed", () => {
    const scene = layoutMermaid(parseMermaid("sequenceDiagram\nA->>+B: start\ndestroy B\nB-->>A: bye\nA->>A: continue"));
    const lifeline = scene.lifelines.find(line => line.participantId === "B")!;
    assert.equal(scene.activations[0]!.y + scene.activations[0]!.height, lifeline.y2);
  });

  it("creates aliased participants on receipt and destroys either message endpoint", () => {
    const source = `sequenceDiagram
      Alice->>Bob: hello
      create participant Carl as Worker
      Alice->>Carl: create
      create actor D as Donald
      Carl->>D: hi
      destroy Carl
      Alice-xCarl: remove
      destroy Bob
      Bob->>Alice: bye`;
    const scene = layoutMermaid(parseMermaid(source));
    const carl = scene.nodes.find(node => node.id === "Carl")!;
    const donald = scene.nodes.find(node => node.id === "D")!;
    const life = scene.lifelines.find(line => line.participantId === "Carl")!;
    assert.ok(carl.y > scene.nodes.find(node => node.id === "Alice")!.y);
    assert.ok(donald.y > carl.y);
    assert.equal(carl.lines[0]?.text, "Worker");
    assert.equal(donald.lines[1]?.text, "Donald");
    assert.equal(scene.edges[1]?.targetPort.y, carl.y + carl.height / 2);
    assert.equal(life.y1, carl.y + carl.height);
    assert.equal(life.y2, scene.edges[3]?.targetPort.y);
    assert.ok(scene.nodes.some(node => node.id === "Carl__destroy"));
    assert.ok(!scene.nodes.some(node => node.id === "Carl__footer" || node.id === "Bob__footer"));
    assert.ok(scene.nodes.some(node => node.id === "D__footer"));
  });

  for (const body of [
    "and wrong", "option wrong", "par work\nelse wrong\nend", "rect invalid\nA->>B: hi\nend",
    "autonumber garbage", "autonumber 1 0", "create participant B", "destroy B",
    "create participant B\nB->>A: wrong", "A->>B: hi\ncreate participant B\nA->>B: again",
    "A->>B: hi\ndestroy B\nA->>C: wrong", "A->>B: hi\ndestroy B\nA->>B: bye\nB->>A: late"
  ]) {
    it(`rejects invalid control syntax: ${body.split("\n")[0]}`, () => {
      assert.throws(() => parseMermaid(`sequenceDiagram\n${body}`),
        (error: unknown) => (error as { code: string }).code === "E_SYNTAX");
    });
  }

  it("retains nesting and participant limits for the new syntax", () => {
    assert.throws(() => parseMermaid("sequenceDiagram\npar first\ncritical second\nA->>B: hi\nend\nend", { limits: { maxDepth: 1 } }), (error: unknown) => (error as { code: string }).code === "E_LIMIT");
    assert.throws(() => parseMermaid("sequenceDiagram\nparticipant A\ncreate participant B\nA->>B: hi", { limits: { maxNodes: 1 } }), (error: unknown) => (error as { code: string }).code === "E_LIMIT");
  });
});
