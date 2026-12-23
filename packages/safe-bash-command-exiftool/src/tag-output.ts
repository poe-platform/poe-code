import type { Invocation } from "./arguments.js";
import type { MetadataTag } from "./png.js";
import type { Resources } from "./resources.js";

/** Suggested output type belongs to the extracted tag, not its source filename. */
export function tagOutputExtension(tag: MetadataTag, filters: Invocation["tagExtensionFilters"], resources: Resources): string | undefined {
  resources.admit("work", filters.length + tag.name.length + 1);
  const extension = !tag.binary ? "txt" : tag.name === "ThumbnailImage" ? "jpg" : tag.name === "ICC_Profile" ? "icc" : tag.name === "XMP" ? "xmp" : "bin";
  let exclusive = false, match: boolean | undefined, wildcard: boolean | undefined;
  for (const filter of filters) {
    resources.admit("work", filter.extension.length + 1);
    exclusive ||= filter.include;
    if (filter.extension === extension) match = filter.include;
    if (filter.extension === "*") wildcard = filter.include;
  }
  return (match ?? wildcard ?? !exclusive) ? extension : undefined;
}
