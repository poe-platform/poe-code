import type { RtfEvent } from './extract.js';

export function renderMetadata(event:Extract<RtfEvent,{kind:'metadata'}>, html:boolean):string {
  if (!html) return event.name.toUpperCase() + ': ' + event.text + '\n';
  let value = '';
  for (const char of event.text) value += char === '&' ? '&amp;' : char === '<' ? '&lt;' : char === '>' ? '&gt;' : char === '"' ? '&quot;' : char;
  return '<dl data-rtf-info="' + event.name + '"><dt>' + event.name + '</dt><dd>' + value + '</dd></dl>';
}
