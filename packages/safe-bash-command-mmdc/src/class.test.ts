import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  layoutMermaid,
  parseMermaid,
  renderMermaidPng,
  renderMermaidSvg,
  verifySceneGeometry
} from "./index.js";

export const CLASS_FIXTURES: Record<string, string> = {
  "class-compartments-visibility": `classDiagram
    class DiagramRenderer {
      <<interface>>
      +renderSvg(source: string) MermaidSvgResult
      +renderPng(source: string) MermaidPngResult
    }
    class DeterministicEngine {
      +string version
      #MermaidLimits defaultLimits
      -MermaidBudget activeBudget
      +parse(source: string) MermaidDocument
      +layout(doc: MermaidDocument) MermaidScene
      -verifyGeometry(scene: MermaidScene) boolean
    }
    DiagramRenderer <|.. DeterministicEngine : implements
  `,
  "class-inheritance-composition-multiplicity": `classDiagram
    class VirtualShell {
      +FileSystem fs
      +exec(command: string) Promise
      +use(plugin: VirtualShellPlugin) VirtualShell
    }
    class CommandRegistry {
      -Map commands
      +register(def: CommandDefinition) void
    }
    class MmdcCommand {
      +string name
      +execute(ctx: CommandContext) Promise
    }
    class ThemeTokens {
      +string canvas
      +string surface
      +string accent
    }
    VirtualShell "1" *-- "1" CommandRegistry : owns
    CommandRegistry "1" o-- "0..*" MmdcCommand : dispatches
    MmdcCommand --> ThemeTokens : resolves
  `,
  "class-namespaces": `classDiagram
    namespace SafeBashCore {
      class ShellHost {
        +string cwd
        +spawn(argv: string[]) number
      }
      class VfsMount {
        +string rootPath
        +readFile(path: string) Uint8Array
      }
    }
    namespace MmdcPlugin {
      class SceneSerializer {
        +serializeSvg(scene: MermaidScene) string
        +encodePng(scene: MermaidScene) Uint8Array
      }
    }
    ShellHost --> VfsMount : reads/writes
    ShellHost ..> SceneSerializer : invokes
  `
};

describe("classDiagram parser, layout, and geometry invariants", () => {
  for (const [source, startMarker, endMarker] of [
    ["Foo-->Bar", "none", "arrow"],
    ["Foo--Bar", "none", "none"],
    ["Repo-->Service", "none", "arrow"],
    ["Foo o--Bar", "umlAggregation", "none"],
    ['"Foo"o--Bar', "umlAggregation", "none"]
  ] as const) {
    it(`preserves endpoint identifiers and markers for ${source}`, () => {
      const doc = parseMermaid(`classDiagram\n${source}`);
      assert.deepEqual(doc.nodes.map(node => node.id), source.startsWith("Repo") ? ["Repo", "Service"] : ["Foo", "Bar"]);
      assert.equal(doc.edges.length, 1);
      assert.equal(doc.edges[0]!.startMarker, startMarker);
      assert.equal(doc.edges[0]!.endMarker, endMarker);
    });
  }

  for (const member of ["+parse(...args)", "+parse(a--b)", "+range: 0..10", "+flag: a--b"]) {
    it(`keeps relation tokens inside member ${member}`, () => {
      const doc = parseMermaid(`classDiagram\nParser : ${member}`);
      assert.deepEqual(doc.nodes.map(node => node.id), ["Parser"]);
      assert.equal(doc.edges.length, 0);
      const node = doc.nodes[0]!;
      assert.equal((member.includes("(") ? node.methods : node.attributes)!.length, 1);
      assert.equal(node.methods?.[0]?.name ?? node.attributes?.[0]?.typeOrReturn, member.includes("(") ? member.slice(1) : member.slice(member.indexOf(":") + 2));
    });
  }

  for (const declaration of ["class Foo { }", "class Foo{}", 'class Foo["Display { }"] { }', "class Foo <<interface>> { }"]) {
    it(`parses empty block ${declaration} without retaining block state`, () => {
      const doc = parseMermaid(`classDiagram\nnamespace Example {\n${declaration}\nclass Bar\n}\nFoo-->Bar : uses.. -- labels`);
      assert.deepEqual(doc.nodes.map(node => node.id), ["Foo", "Bar"]);
      assert.deepEqual(doc.nodes[0]!.methods, []);
      assert.equal(doc.nodes[0]!.groupId, "Example");
      assert.equal(doc.nodes[0]!.label, declaration.includes("Display") ? "Display { }" : "Foo");
      assert.equal(doc.nodes[0]!.stereotype, declaration.includes("interface") ? "interface" : undefined);
      assert.equal(doc.edges[0]!.label, "uses.. -- labels");
    });
  }

  for (const [name, source] of Object.entries(CLASS_FIXTURES)) {
    it(`parses, lays out, and satisfies all geometric invariants for ${name}`, () => {
      const doc = parseMermaid(source);
      assert.equal(doc.family, "class");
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

describe("classDiagram notes", () => {
  it("places a rotation reminder beside the shared Credentials dependency", () => {
    const source = `classDiagram
class Transport {
 <<interface>>
 +send() void
}
Transport <|.. HttpTransport
Transport <|.. QueueTransport
HttpTransport ..> Credentials : vérifie
QueueTransport ..> Credentials : 認証
note for Credentials "Rotate every thirty days"`;
    const doc = parseMermaid(source);
    assert.deepEqual(doc.notes[0]?.targetIds, ["Credentials"]);
    assert.equal(doc.nodes.length, 4);
    assert.equal(doc.edges.length, 4);
    const scene = layoutMermaid(doc);
    const target = scene.nodes.find(node => node.id === "Credentials")!;
    assert.equal(scene.notes[0]!.y, target.y);
    assert.ok(scene.notes[0]!.x > target.x + target.width);
    assert.ok(verifySceneGeometry(scene).ok);
    assert.match(renderMermaidSvg(source).svg, /Rotate every thirty days/);
  });

  it("draws a dashed, unmarked leader only for an attached class note", () => {
    const source = `classDiagram
class Foo
note for Foo "Attached"
note "Standalone"`;
    const scene = layoutMermaid(parseMermaid(source));
    assert.equal(scene.edges.length, 1);
    const leader = scene.edges[0]!;
    assert.equal(leader.from, "Foo");
    assert.equal(leader.to, scene.notes[0]!.id);
    assert.equal(leader.lineStyle, "dotted");
    assert.equal(leader.startMarker, undefined);
    assert.equal(leader.endMarker, undefined);
    assert.equal(leader.sourcePort.x, scene.nodes[0]!.x + scene.nodes[0]!.width);
    assert.equal(leader.targetPort.x, scene.notes[0]!.x);
    assert.match(renderMermaidSvg(source).svg, /stroke-dasharray="5 4"/);
  });

  it("routes around an intervening class even when its name matches a generated note ID", () => {
    const source = `classDiagram
class A
note for A "Attached"
class class_note_1`;
    const scene = layoutMermaid(parseMermaid(source));
    assert.notEqual(scene.notes[0]!.id, "class_note_1");
    assert.equal(scene.edges[0]!.to, scene.notes[0]!.id);
    assert.ok(verifySceneGeometry(scene).ok);
  });

  it("renders standalone notes without creating classes or relationships", () => {
    const source = String.raw`classDiagram
note "Overview: A --> B"
note "First\nSecond"`;
    const doc = parseMermaid(source);
    assert.deepEqual(doc.nodes, []);
    assert.deepEqual(doc.edges, []);
    assert.deepEqual(doc.notes.map(note => note.targetIds), [[], []]);
    const scene = layoutMermaid(doc);
    assert.deepEqual(scene.notes[1]?.lines.map(line => line.text), ["First", "Second"]);
    assert.ok(verifySceneGeometry(scene).ok);
    assert.ok(renderMermaidPng(source).png.length > 100);
  });

  it("resolves forward references and keeps Note usable as a class", () => {
    const doc = parseMermaid(`classDiagram
note for Key "Keep safe"
class Key["API key"]
Note --> Key
Note : +title`);
    assert.deepEqual(doc.notes[0]?.targetIds, ["Key"]);
    assert.deepEqual(doc.nodes.map(node => node.label), ["API key", "Note"]);
    assert.equal(doc.edges[0]?.from, "Note");
    assert.equal(doc.nodes[1]?.attributes?.[0]?.name, "title");
  });

  it("charges notes against node and label limits", () => {
    const source = 'classDiagram\nnote "first"\nnote "second"';
    assert.throws(() => parseMermaid(source, { limits: { maxNodes: 1 } }), /limit/i);
    assert.throws(() => parseMermaid(source, { limits: { maxLabelBytes: 3 } }), /label/i);
  });

  for (const invalid of ['note for "missing target"', 'note for A unquoted', 'note "text" trailing', 'note "<script>"']) {
    it(`rejects ${invalid}`, () => {
      assert.throws(() => parseMermaid(`classDiagram\n${invalid}`));
    });
  }
});
