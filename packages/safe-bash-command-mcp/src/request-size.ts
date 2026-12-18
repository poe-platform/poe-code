/** Count validated JSON without allocating its serialization or a UTF-8 buffer. */
export function checkRequestSize(value: unknown, maxBytes: number, message: string): void {
  if (maxBytes === Infinity) return;
  let bytes = 0;
  function add(count: number): void {
    bytes += count;
    if (bytes > maxBytes) throw new Error(message);
  }
  function string(text: string): void {
    add(2);
    for (let index = 0; index < text.length; index++) {
      const code = text.charCodeAt(index);
      if (code === 34 || code === 92 || code === 8 || code === 9 || code === 10 || code === 12 || code === 13) add(2);
      else if (code < 32) add(6);
      else if (code < 128) add(1);
      else if (code < 2048) add(2);
      else if (code >= 0xd800 && code <= 0xdfff) {
        const next = text.charCodeAt(index + 1);
        if (code <= 0xdbff && next >= 0xdc00 && next <= 0xdfff) { add(4); index++; }
        else add(6); // JSON escapes unpaired UTF-16 surrogates.
      } else add(3);
    }
  }
  function* children(item: object): Generator<unknown> {
    if (Array.isArray(item)) {
      add(Math.max(0, item.length - 1));
      for (let index = 0; index < item.length; index++) yield item[index];
    } else {
      let first = true;
      for (const key in item) {
        if (!Object.hasOwn(item, key)) continue;
        add(first ? 1 : 2); // Colon and, after the first field, comma.
        first = false;
        string(key);
        yield (item as Record<string, unknown>)[key];
      }
    }
  }
  const stack: Generator<unknown>[] = [];
  let item = value;
  while (true) {
    if (typeof item === "string") string(item);
    else if (item === null) add(4);
    else if (typeof item === "object") { add(2); stack.push(children(item)); }
    else add(String(item).length);
    while (stack.length) {
      const next = stack[stack.length - 1]!.next();
      if (!next.done) { item = next.value; break; }
      stack.pop();
    }
    if (!stack.length) return;
  }
}
