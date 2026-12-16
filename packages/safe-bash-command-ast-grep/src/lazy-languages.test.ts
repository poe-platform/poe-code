import { expect, it, vi } from 'vitest';

it('keeps import and help grammar-free and loads only languages searched', async () => {
  let count = 0;
  const Module = new Proxy(WebAssembly.Module, {
    construct(target, args) {
      count++;
      return Reflect.construct(target, args);
    }
  });
  vi.stubGlobal('WebAssembly', new Proxy(WebAssembly, {
    get(target, property, receiver) {
      return property === 'Module' ? Module : Reflect.get(target, property, receiver);
    }
  }));
  try {
    const { run } = await import('./test-support.js');
    expect(count).toBe(1);
    for (const command of ['ast-grep', 'sg']) {
      const help = await run(['--help'], {}, '', {}, { command });
      expect(help.exitCode).toBe(0);
      expect(help.stdout).toContain('ast-grep');
      expect(count).toBe(1);
    }
    for (const [file, source, expected] of [
      ['/a.ts', 'print(value);', 1],
      ['/a.py', 'print(value)', 2],
      ['/a.rs', 'fn main() { print(value); }', 3],
      ['/a.py', 'print(other)', 3],
      ['/a.rs', 'fn main() { print(other); }', 3]
    ] as const) {
      const result = await run(['-p', 'print($X)', '--json=compact', file], { [file]: source });
      expect(result.exitCode).toBe(0);
      expect(result.stderr).toBe('');
      expect(JSON.parse(result.stdout)).toHaveLength(1);
      expect(count).toBe(expected);
    }
  } finally {
    vi.unstubAllGlobals();
  }
});
