#!/usr/bin/env node
import { resolve } from 'node:path';
import { writeFile } from 'node:fs/promises';
import { recognize, readTesseractImages, parseTesseract, tesseractConfigs } from './index.js';
import { read, readModels, listLanguages } from './cli-io.js';


try {
  const request = parseTesseract(process.env.TESSDATA_PREFIX
    ? ['--tessdata-dir', process.env.TESSDATA_PREFIX, ...process.argv.slice(2)]
    : process.argv.slice(2));
  if (typeof request === 'string') process.stdout.write(request);
  else if ('listLanguages' in request) process.stdout.write(await listLanguages(request.tessdataDir));
  else {
    const controller = new AbortController();
    const abort = () => controller.abort(new Error('OCR interrupted'));
    process.once('SIGINT', abort);
    try {
      const inputNames = [];
      const image = await readTesseractImages(await read(request.input, 64 << 20, controller.signal), (path, maxBytes) => {
        inputNames.push(path);
        return read(resolve(path), maxBytes, controller.signal);
      });
      const models = await readModels(request, controller.signal);
      const config = [];
      let remaining = 65536 - request.config.reduce((total, text) => total + Buffer.byteLength(text), 0);
      if (remaining < 0) throw new Error('OCR configuration byte limit exceeded');
      for (const file of request.configFiles) {
        const data = Object.hasOwn(tesseractConfigs, file) ? Buffer.from(tesseractConfigs[file]) : await read(file, remaining, controller.signal);
        remaining -= data.length;
        if (remaining < 0) throw new Error('OCR configuration byte limit exceeded');
        config.push(new TextDecoder('utf-8', { fatal: true }).decode(data));
      }
      config.push(...request.config);
      const dictionaries = {};
      for (const key of ['userWords', 'userPatterns']) {
        if (request[key] === undefined) continue;
        const bytes = await read(request[key], remaining, controller.signal);
        remaining -= bytes.length;
        dictionaries[key] = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
      }
      const result = await recognize(image, { inputName: request.input, inputNames, language: request.language, config, oem: request.oem, ...dictionaries, ...models, psm: request.psm, dpi: request.dpi, signal: controller.signal });
      if (result.diagnostics) process.stderr.write(result.diagnostics);
      for (const artifact of result.artifacts) {
        if (!['stdout', '-'].includes(request.outputBase) || artifact.extension === 'processed.tif') await writeFile(`${request.outputBase}.${artifact.extension}`, artifact.data);
        else process.stdout.write(artifact.data);
      }
    } finally { process.off('SIGINT', abort); }
  }
} catch (error) {
  process.stderr.write(`tesseract: ${error.message}\n`);
  process.exitCode = 1;
}
