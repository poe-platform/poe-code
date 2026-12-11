import { expect, it } from "vitest";
import { isPathWithin } from "../src/contracts/virtual-path.js";
import { appendRelocation, movedPath, type PathRelocation } from "../src/fs/overlay/path-relocation.js";

it("composed relocations match sequential renames for complete paths", () => {
  const renames = [
    { source: "/a", destination: "/b" }, { source: "/b", destination: "/a" },
    { source: "/a/x", destination: "/a/y" }, { source: "/a/y", destination: "/a/x" },
    { source: "/b/x", destination: "/b/y" }, { source: "/b/y", destination: "/b/x" },
    { source: "/a/x", destination: "/b/x" }, { source: "/b/x", destination: "/a/x" }
  ];
  const operands = ["/", "/a", "/b", "/a/x", "/a/y", "/b/x", "/b/y", "/a-extra", "/a/xy"]
    .flatMap(path => [path, path + "/file", path + "/child/file"]);
  for (const first of renames) for (const second of renames) for (const third of renames) {
    let moves: PathRelocation[] = [];
    const expected = [...operands];
    for (const rename of [first, second, third]) {
      const original = moves.map(move => ({ ...move }));
      const next = appendRelocation(moves, rename.source, rename.destination);
      expect(moves).toEqual(original);
      moves = next;
      for (let index = 0; index < operands.length; index++) {
        const path = expected[index]!;
        if (isPathWithin(rename.source, path)) expected[index] = rename.destination + path.slice(rename.source.length);
      }
      expect(operands.map(path => movedPath(path, moves))).toEqual(expected);
    }
  }
});

it("nested cycles retain only the distinct path mappings", () => {
  let moves: PathRelocation[] = [];
  for (let index = 0; index < 64; index++) {
    moves = appendRelocation(moves, "/outer/tree", "/outer/moved");
    moves = appendRelocation(moves, "/outer", "/else");
    moves = appendRelocation(moves, "/else/moved", "/else/tree");
    moves = appendRelocation(moves, "/else", "/outer");
    expect(moves.length).toBeLessThanOrEqual(4);
    expect(movedPath("/outer/tree/file", moves)).toBe("/outer/tree/file");
    expect(movedPath("/outer/moved/file", moves)).toBe("/outer/tree/file");
    expect(movedPath("/else/moved/file", moves)).toBe("/outer/tree/file");
    expect(movedPath("/else/tree/file", moves)).toBe("/outer/tree/file");
    expect(movedPath("/else/file", moves)).toBe("/outer/file");
  }
});
