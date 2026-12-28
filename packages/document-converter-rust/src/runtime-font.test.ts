import {afterEach, expect, it, vi} from 'vitest';
import {createConverter} from './runtime.js';

const {decodeCjkFont} = vi.hoisted(() => ({decodeCjkFont: vi.fn(() => new Uint8Array([10, 20, 30]))}));
vi.mock('@poe-code/document-fonts', () => ({decodeCjkFont}));
afterEach(() => {vi.restoreAllMocks(); decodeCjkFont.mockReset(); decodeCjkFont.mockReturnValue(new Uint8Array([10, 20, 30]));});
const request = {mode: 'html' as const, format: 'pdf' as const, html: '<p>中文</p>'};

function host(sharedFont = true) {
  const memory = new WebAssembly.Memory({initial: 1});
  const metadata = new TextEncoder().encode('{"diagnostics":[],"usage":{}}');
  const output = new Uint8Array(memory.buffer, 2048, 5 + metadata.length + 1);
  new DataView(memory.buffer, 2049, 4).setUint32(0, metadata.length, true);
  output.set(metadata, 5); output[output.length - 1] = 42;
  let next = 64;
  const wasm = {
    memory,
    document_alloc: vi.fn((length: number) => {const address = next; next += length; return address;}),
    document_set_cjk_font: sharedFont ? vi.fn(() => 1) : undefined,
    document_start: vi.fn(() => 1), document_step: () => 1,
    document_result: () => BigInt(output.length) << 32n | 2048n,
    document_drop: vi.fn(), document_free: vi.fn(),
  };
  const module = new WebAssembly.Module(new Uint8Array([0,97,115,109,1,0,0,0]));
  return {wasm, module, instance: {exports: wasm} as unknown as WebAssembly.Instance};
}

it('lazily decodes once and copies the shared font into each fresh PDF instance', async () => {
  const first = host(), second = host();
  vi.spyOn(WebAssembly, 'instantiate').mockResolvedValueOnce(first.instance).mockResolvedValueOnce(second.instance);
  const convert = createConverter(async () => first.module);
  expect(decodeCjkFont).not.toHaveBeenCalled();
  expect((await convert(request)).bytes).toEqual(new Uint8Array([42]));
  expect((await convert(request)).bytes).toEqual(new Uint8Array([42]));
  expect(decodeCjkFont).toHaveBeenCalledTimes(1);
  for (const {wasm} of [first, second]) {
    expect(wasm.document_set_cjk_font).toHaveBeenCalledWith(64, 3);
    expect(new Uint8Array(wasm.memory.buffer, 64, 3)).toEqual(new Uint8Array([10,20,30]));
    expect(wasm.document_free).not.toHaveBeenCalledWith(64, 3);
  }
});

it.each(['legacy', 'docx', 'custom'])('does not load unused shared font data for %s', async mode => {
  const {module, instance, wasm} = host(mode !== 'legacy');
  vi.spyOn(WebAssembly, 'instantiate').mockResolvedValue(instance);
  const convert = createConverter(async () => module);
  await convert({...request, ...(mode === 'docx' ? {format: 'docx' as const} : {}),
    ...(mode === 'custom' ? {options: {pdfFonts: [{id: 'custom', bytes: new Uint8Array([1])}]}} : {})});
  expect(decodeCjkFont).not.toHaveBeenCalled();
  if (wasm.document_set_cjk_font) expect(wasm.document_set_cjk_font).not.toHaveBeenCalled();
});

it('retries failed font decoding and checks cancellation before allocating it', async () => {
  const {module, instance, wasm} = host();
  vi.spyOn(WebAssembly, 'instantiate').mockResolvedValue(instance);
  const convert = createConverter(async () => module);
  decodeCjkFont.mockImplementationOnce(() => {throw Error('Font unavailable');});
  await expect(convert(request)).rejects.toThrow('Font unavailable');
  expect(wasm.document_alloc).not.toHaveBeenCalled();
  const controller = new AbortController();
  decodeCjkFont.mockImplementationOnce(() => {controller.abort(); return new Uint8Array([1]);});
  await expect(convert(request, {signal: controller.signal})).rejects.toMatchObject({code: 'E_CANCELLED'});
  expect(wasm.document_alloc).not.toHaveBeenCalled();
  await convert(request);
  expect(decodeCjkFont).toHaveBeenCalledTimes(2);
});

it('reports font allocation failure before starting conversion', async () => {
  const {module, instance, wasm} = host();
  wasm.document_alloc.mockReturnValue(0);
  vi.spyOn(WebAssembly, 'instantiate').mockResolvedValue(instance);
  await expect(createConverter(async () => module)(request)).rejects.toMatchObject({code: 'E_LIMIT'});
  expect(wasm.document_set_cjk_font).not.toHaveBeenCalled();
  expect(wasm.document_start).not.toHaveBeenCalled();
});
