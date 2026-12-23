import type { Invocation } from "./arguments.js";
import type { MetadataTag } from "./png.js";
import type { Resources } from "./resources.js";

/** Suggested output type belongs to the extracted tag, not its source filename. */
export function tagOutputExtension(tag: MetadataTag, invocation: Invocation, resources: Resources): string | undefined {
  const filters = invocation.tagExtensionFilters;
  resources.admit("work", filters.length + tag.name.length + 1);
  let extension = "txt";
  if (invocation.binary && tag.binary) {
    const bytes = tag.raw;
    resources.admit("work", Math.min(bytes.length, 4097));
    if (bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) extension = "jpg";
    else if (tag.name === "ICC_Profile") extension = "icc";
    else if (tag.name === "XMP") extension = "xmp";
    // Native ExifTool checks at most the first 4097 bytes for a binary NUL.
    else for (let index = 0; index < Math.min(bytes.length, 4097); index++) {
      if (bytes[index] === 0) { extension = "dat"; break; }
    }
  }
  let exclusive = false, match: boolean | undefined, wildcard: boolean | undefined;
  for (const filter of filters) {
    resources.admit("work", filter.extension.length + 1);
    exclusive ||= filter.include;
    if (filter.extension === extension) match = filter.include;
    if (filter.extension === "*") wildcard = filter.include;
  }
  return (match ?? wildcard ?? !exclusive) ? extension : undefined;
}
