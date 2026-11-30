import { parseXmlSteps } from "@poe-code/safe-fs/xml";

/** Read simple XMP properties by namespace, regardless of the packet's prefix. */
export function* readXmpTextPropertiesSteps(profile: Uint8Array): Generator<void, Record<string, string>, void> {
  try {
    const parser = parseXmlSteps(new TextDecoder("utf-8", { fatal: true }).decode(profile), {
      maxDepth: 64, maxNodes: 65536, maxAttributes: 65536, maxTextLength: 16 * 1024 * 1024
    });
    let next = parser.next();
    while (!next.done) { yield; next = parser.next(); }
    const properties: Record<string, string> = {};
    const pending = [next.value];
    while (pending.length) {
      const element = pending.pop()!;
      if (element.namespace === "http://ns.adobe.com/xap/1.0/" && !element.children.length)
        properties[`xmp:${element.localName}`] = element.text;
      for (const attribute of element.attributes)
        if (attribute.namespace === "http://ns.adobe.com/xap/1.0/")
          properties[`xmp:${attribute.localName}`] = attribute.value;
      pending.push(...element.children);
      yield;
    }
    return properties;
  } catch {
    return {}; // Invalid optional metadata must not prevent image inspection.
  }
}
