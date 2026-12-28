import { expect, it, vi } from 'vitest';

it('compiles only used grammars and reuses them across synchronous searches and rewrites', async () => {
  const decode = vi.spyOn(globalThis, 'atob');
  const modules: WebAssembly.Module[] = [];
  const Module = new Proxy(WebAssembly.Module, {
    construct(target, args) {
      const module = Reflect.construct(target, args) as WebAssembly.Module;
      modules.push(module);
      return module;
    }
  });
  vi.stubGlobal('WebAssembly', new Proxy(WebAssembly, {
    get(target, property, receiver) {
      return property === 'Module' ? Module : Reflect.get(target, property, receiver);
    }
  }));
  try {
    const { parseCode, findMatches, rewriteCode, languageFor } = await import('./index.js');
    // Only the shared async runtime is initialized so parseCode remains synchronous.
    // Brotli decodes its shared dictionary once, independently of grammar loading.
    expect(modules).toHaveLength(1);
    expect(decode).toHaveBeenCalledTimes(2);
    expect(languageFor('example.py')).toBe('python');
    expect(findMatches(parseCode('print(value)', 'javascript'), 'print($X)')).toHaveLength(1);
    expect(modules).toHaveLength(1);
    expect(decode).toHaveBeenCalledTimes(2);
    for (const [filename, source, count] of [
      ['example.py', 'print(value)', 2],
      ['example.py', 'print(other)', 2],
      ['example.rs', 'fn main() { print(value); }', 3],
      ['example.py', 'print(value)', 3],
      ['example.rs', 'fn main() { print(other); }', 3]
    ] as const) {
      const tree = parseCode(source, filename);
      expect(tree.errors).toEqual([]);
      const matches = findMatches(tree, 'print($X)');
      expect(matches).toHaveLength(1);
      expect(rewriteCode(tree, 'print($X)', 'log($X)')).toBe(source.replace('print(', 'log('));
      expect(modules).toHaveLength(count);
      expect(decode).toHaveBeenCalledTimes(count + 1);
    }
    expect(WebAssembly.Module.exports(modules[1]!).some(entry => entry.name === 'tree_sitter_python')).toBe(true);
    expect(WebAssembly.Module.exports(modules[2]!).some(entry => entry.name === 'tree_sitter_rust')).toBe(true);
  } finally {
    vi.unstubAllGlobals();
    decode.mockRestore();
  }
});
