import { posixPath } from '@poe-code/safe-fs/core';
import type { FdMemory } from './memory.js';
const placeholders = ['{/.}', '{//}', '{/}', '{.}', '{}'];
export function fdTemplate(template: string): { parts: { text: string; replacement: boolean }[]; count: number } {
  const parts: {text:string;replacement:boolean}[]=[]; let literal='',count=0;
  for (let i=0;i<template.length;) {
    if (template.startsWith('{{',i) || template.startsWith('}}',i)) { literal+=template[i]; i+=2; continue; }
    const token=placeholders.find(t=>template.startsWith(t,i));
    if (token) { if (literal) { parts.push({text:literal,replacement:false}); literal=''; } parts.push({text:token,replacement:true}); count++; i+=token.length; }
    else literal+=template[i++]!;
  }
  if (literal) parts.push({text:literal,replacement:false});
  return {parts,count};
}
export function formatFdPath(template: string | ReturnType<typeof fdTemplate>, path: string, separator = '/', memory?: FdMemory): string {
  const { parts } = typeof template === 'string' ? fdTemplate(template) : template;
  const base = posixPath.basename(path), extension = posixPath.extname(base);
  const components: Record<string, string> = {
    '{}': path, '{/}': base, '{//}': posixPath.dirname(path),
    '{.}': path.slice(path.startsWith('./') ? 2 : 0, path.length - extension.length),
    '{/.}': extension ? base.slice(0, -extension.length) : base,
  };
  const replacements = new Map<string, { text: string; length: number }>();
  let length = 0;
  for (const part of parts) {
    if (!part.replacement) { length += part.text.length; continue; }
    let replacement = replacements.get(part.text);
    if (!replacement) {
      const text = components[part.text]!;
      let size = text.length;
      if (separator !== '/') for (let i = 0; i < text.length; i++) {
        if (text[i] === '/') size += separator.length - 1;
      }
      replacement = { text, length: size };
      replacements.set(part.text, replacement);
    }
    length += replacement.length;
  }
  // Admit the actual expanded length before separator replacement and joining.
  // Covers UTF-16 strings, byte encoding, argument carriers and output buffering.
  memory?.reserve(128 + length * 48);
  if (separator !== '/') for (const replacement of replacements.values()) {
    replacement.text = replacement.text.replaceAll('/', () => separator);
  }
  return parts.map(part => part.replacement ? replacements.get(part.text)!.text : part.text).join('');
}
