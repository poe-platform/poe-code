import { pdfEncryption } from "./pdf-encryption.js";
import { PdfWatermark } from "./pdf-watermark.js";
import { courierPdfFont } from "./courier-pdf-font.js";
import { PdfOutline } from "./pdf-outline.js";
import { pdfaPart, writePdfa } from "./pdfa.js";
import { useTaggedPdf, writePdfStructure } from "./pdf-tags.js";
import { PdfDocument, dictGet, dictSet, dictDelete, cosName, cosDict, cosNumber, cosArray, cosString, embedTrueTypeFontInCos, decodePdfString, type PdfCosNode } from "@poe-code/pdf-ast";

/** Parse ordered, one-based page selections without coercing malformed input. */
export function pdfPageIndices(range: string, pageCount: number): number[] {
  const indices: number[] = [];
  for (const selection of range.split(",")) {
    const parts = selection.trim().split("-").map(part => part.trim());
    if (parts.length > 2 || parts.some(part => !part || [...part].some(char => char < "0" || char > "9"))) {
      throw new RangeError("Invalid PDF PageRange");
    }
    const start = Number(parts[0]), end = Number(parts[1] ?? parts[0]);
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 1 || end < 1) throw new RangeError("Invalid PDF PageRange");
    if (start <= end) {
      for (let page = start; page <= Math.min(end, pageCount); page++) indices.push(page - 1);
    } else {
      for (let page = Math.min(start, pageCount); page >= end; page--) indices.push(page - 1);
    }
  }
  if (!indices.length) throw new RangeError("PDF PageRange selects no pages");
  return indices;
}

export function pdfPageLayout(value: unknown): string | undefined {
  if (value === 1 || value === "1") return "SinglePage";
  if (value === 2 || value === "2") return "OneColumn";
  if (value === 3 || value === "3") return "TwoColumnRight";
  return undefined;
}

/** Opening destinations use final output page identities and geometry. */
export function pdfOpeningDestination(mode: unknown, zoom: unknown, page: PdfCosNode, height: number): PdfCosNode | undefined {
  if (mode === 1 || mode === "1") return cosArray([page, cosName("Fit")]);
  if (mode === 2 || mode === "2") return cosArray([page, cosName("FitH"), cosNumber(height)]);
  if (mode === 3 || mode === "3") return cosArray([page, cosName("FitBH"), cosNumber(height)]);
  if (mode === undefined || mode === 0 || mode === "0" || mode === 4 || mode === "4") {
    const percentage = typeof zoom === "number" ? zoom : typeof zoom === "string" && zoom.trim() ? Number(zoom) : 100;
    const scale = (mode === 4 || mode === "4") && Number.isFinite(percentage) && percentage > 0 ? percentage / 100 : 0;
    return cosArray([page, cosName("XYZ"), {kind: "null"}, {kind: "null"}, cosNumber(scale)]);
  }
  return undefined;
}

export function applyPdfFilter(bytes: Uint8Array, filterOptions?: string, writerPageGeometry = false): Uint8Array {
  let pdfDoc = PdfDocument.load(bytes), changed = false;
  const title = pdfDoc.getMetadata().title;
  let displayDocumentTitle: unknown, hideViewerToolbar: unknown, hideViewerMenubar: unknown, hideViewerWindowControls: unknown, resizeWindowToInitialPage: unknown, centerWindow: unknown;
  let fullScreen = false;
  let initialPage: unknown, magnification: unknown, zoom: unknown;
  if (filterOptions?.trim().startsWith("{")) {
    let parsedFilter: Record<string, unknown>;
    try {
      parsedFilter = JSON.parse(filterOptions) as Record<string, unknown>;
      // Empty FilterData reads Matbee's profile, whose InitialView default is 1.
      if (Object.keys(parsedFilter).length === 0) parsedFilter.InitialView = 1;
    } catch {
      // Ignore invalid JSON FilterData per LibreOffice fallback profile.
      parsedFilter = {};
    }
    const unwrap = (k: string) => {
      const v = parsedFilter[k];
      return v && typeof v === "object" && "value" in v ? (v as { value: unknown }).value : v;
    };
    const addStream = unwrap("IsAddStream");
    if (addStream === true || addStream === "true") throw new Error("Hybrid PDF export requires the asynchronous Word conversion API");
    const bookmarks = unwrap("ExportBookmarks");
    if (bookmarks === false || bookmarks === "false") dictDelete(pdfDoc.cos.resolveDict(pdfDoc.cos.rootRef)!, "Outlines");
    const pageRangeVal = unwrap("PageRange");
    if (typeof pageRangeVal === "string" && pageRangeVal.trim().length > 0) {
      const indices = pdfPageIndices(pageRangeVal, pdfDoc.pageCount);
      if (indices.length !== pdfDoc.pageCount || indices.some((page, index) => page !== index)) {
        const filteredDoc = PdfDocument.create();
        filteredDoc.copyPagesFrom(pdfDoc, indices);
        filteredDoc.setMetadata(pdfDoc.getMetadata());
        const outline = new PdfOutline(filteredDoc.cos);
        const copyOutlines = (parent: PdfCosNode | undefined, level: number) => {
          const dictionary = pdfDoc.cos.resolveDict(parent);
          for (let node = dictionary && dictGet(dictionary, "First"); node;) {
            const entry = pdfDoc.cos.resolveDict(node);
            if (!entry) break;
            const destination = pdfDoc.cos.resolveArray(dictGet(entry, "Dest"));
            const target = destination?.items[0], title = dictGet(entry, "Title"), y = destination?.items[3];
            const selected = target?.kind === "ref" ? indices.findIndex(index => pdfDoc.getPage(index).ref.objectNumber === target.objectNumber) : -1;
            const included = selected >= 0 && title?.kind === "string";
            if (included) outline.add(level, decodePdfString(title), filteredDoc.getPage(selected).ref, y?.kind === "number" ? y.value : filteredDoc.getPage(selected).height);
            copyOutlines(node, level + (included ? 1 : 0));
            node = dictGet(entry, "Next");
          }
        };
        copyOutlines(dictGet(pdfDoc.cos.resolveDict(pdfDoc.cos.rootRef)!, "Outlines"), 1);
        const destinations = pdfDoc.cos.resolveDict(dictGet(pdfDoc.cos.resolveDict(pdfDoc.cos.rootRef)!, "Dests"));
        const selectedDestinations = cosDict({});
        for (const {key, value} of destinations?.entries ?? []) {
          const destination = pdfDoc.cos.resolveArray(value), target = destination?.items[0];
          const selected = target?.kind === "ref" ? indices.findIndex(index => pdfDoc.getPage(index).ref.objectNumber === target.objectNumber) : -1;
          if (selected >= 0) dictSet(selectedDestinations, key.decoded, cosArray([filteredDoc.getPage(selected).ref, ...destination!.items.slice(1)]));
        }
        if (selectedDestinations.entries.length) dictSet(filteredDoc.cos.resolveDict(filteredDoc.cos.rootRef)!, "Dests", filteredDoc.cos.allocateObject(selectedDestinations));
        pdfDoc = filteredDoc;
      }
    }
    const openBookmarkLevels = Number(unwrap("OpenBookmarkLevels") ?? -1);
    if (Number.isInteger(openBookmarkLevels) && openBookmarkLevels >= 0) {
      const updateCounts = (node: PdfCosNode | undefined, depth: number): number => {
        const entry = pdfDoc.cos.resolveDict(node);
        if (!entry) return 0;
        let count = 0;
        for (let child = dictGet(entry, "First"); child;) {
          const visible = updateCounts(child, depth + 1);
          count += depth < openBookmarkLevels ? 1 + Math.max(0, visible) : -1;
          child = dictGet(pdfDoc.cos.resolveDict(child)!, "Next");
        }
        if (count && (depth || count > 0)) dictSet(entry, "Count", cosNumber(count));
        else dictDelete(entry, "Count");
        return count;
      };
      updateCounts(dictGet(pdfDoc.cos.resolveDict(pdfDoc.cos.rootRef)!, "Outlines"), 0);
    }
    const convertTargets = unwrap("ConvertOOoTargetToPDFTarget");
    if (convertTargets === true || convertTargets === "true") {
      for (const page of pdfDoc.getPages()) {
        const annotations = pdfDoc.cos.resolveArray(dictGet(page.dict, "Annots"));
        for (const annotation of annotations?.items ?? []) {
          const dictionary = pdfDoc.cos.resolveDict(annotation);
          const action = dictionary && pdfDoc.cos.resolveDict(dictGet(dictionary, "A"));
          const type = action && dictGet(action, "S"), uri = action && dictGet(action, "URI");
          if (!action || type?.kind !== "name" || type.decoded !== "URI" || uri?.kind !== "string") continue;
          const target = decodePdfString(uri);
          // Preserve authored URL spelling; inspect only the path suffix.
          let end = target.length, schemeEnd = -1, lastSlash = -1, authority = false;
          for (let index = 0; index < target.length; index++) {
            const char = target[index];
            if (char === "?" || char === "#") {end = index; break;}
            if (char === ":" && lastSlash < 0) schemeEnd = index;
            if (char === "/") {
              authority = lastSlash === index - 1 && index === schemeEnd + 2;
              lastSlash = index;
            }
          }
          const suffix = target.slice(Math.max(0, end - 4), end).toLowerCase();
          if (!authority && (suffix === ".odt" || suffix === ".odm"))
            dictSet(action, "URI", cosString(target.slice(0, end - 3) + "pdf" + target.slice(end)));
        }
      }
    }
    const initialView = unwrap("InitialView");
    const catalog = pdfDoc.cos.resolveDict(pdfDoc.cos.rootRef)!;
    if (initialView === 1 || initialView === "1") dictSet(catalog, "PageMode", cosName("UseOutlines"));
    else if (initialView === 2 || initialView === "2") dictSet(catalog, "PageMode", cosName("UseThumbs"));
    else if (initialView === 0 || initialView === "0") dictDelete(catalog, "PageMode");
    const layout = pdfPageLayout(unwrap("PageLayout"));
    if (layout) dictSet(pdfDoc.cos.resolveDict(pdfDoc.cos.rootRef)!, "PageLayout", cosName(layout));
    displayDocumentTitle = unwrap("DisplayPDFDocumentTitle");
    hideViewerToolbar = unwrap("HideViewerToolbar");
    hideViewerMenubar = unwrap("HideViewerMenubar");
    hideViewerWindowControls = unwrap("HideViewerWindowControls");
    resizeWindowToInitialPage = unwrap("ResizeWindowToInitialPage");
    centerWindow = unwrap("CenterWindow");
    const openInFullScreenMode = unwrap("OpenInFullScreenMode");
    fullScreen = openInFullScreenMode === true || openInFullScreenMode === "true";
    initialPage = unwrap("InitialPage");
    magnification = unwrap("Magnification");
    zoom = unwrap("Zoom");
    const watermark = PdfWatermark.fromFilter(parsedFilter);
    if (watermark) {
      const font = embedTrueTypeFontInCos(pdfDoc.cos, watermark.font, watermark.glyphs);
      for (const page of pdfDoc.getPages()) {
        const resources = page.getResourcesDict();
        for (const [kind, key, value] of [
          ["Font", "WatermarkFont", font],
          ["ExtGState", "WatermarkAlpha", cosDict({ca: cosNumber(0.5), CA: cosNumber(0.5)})]
        ] as const) {
          const dictionary = pdfDoc.cos.resolveDict(dictGet(resources, kind)) ?? cosDict({});
          dictSet(dictionary, key, value); dictSet(resources, kind, dictionary);
        }
        const original = page.getRawContentStream();
        const suffix = new TextEncoder().encode("\nQ\n" + [...watermark.content(page.width, page.height)].join(""));
        const content = new Uint8Array(2 + original.length + suffix.length);
        content.set([113, 10]); content.set(original, 2); content.set(suffix, 2 + original.length);
        page.setRawContentStream(content);
      }
    }
    if (useTaggedPdf(filterOptions)) writePdfStructure(pdfDoc);
    const verVal = unwrap("SelectPdfVersion");
    if (verVal === 15 || verVal === "15") pdfDoc.setVersion("1.5");
    else if (verVal === 16 || verVal === "16") pdfDoc.setVersion("1.6");
    else if (verVal === 17 || verVal === "17") pdfDoc.setVersion("1.7");
    else if (verVal === 20 || verVal === "20") pdfDoc.setVersion("2.0");
    const archival = pdfaPart(filterOptions);
    if (archival) writePdfa(pdfDoc, archival);
    changed = true;
  }
  const openingIndex = Number(initialPage ?? 1) - 1;
  const catalog = pdfDoc.cos.resolveDict(pdfDoc.cos.rootRef)!;
  const preferences = pdfDoc.cos.resolveDict(dictGet(catalog, "ViewerPreferences")) ?? cosDict({});
  if (title && displayDocumentTitle !== false && displayDocumentTitle !== "false") {
    dictSet(preferences, "DisplayDocTitle", {kind: "boolean", value: true});
    dictSet(catalog, "ViewerPreferences", preferences);
    changed = true;
  } else if (dictGet(preferences, "DisplayDocTitle")) {
    dictDelete(preferences, "DisplayDocTitle");
    changed = true;
  }
  for (const [key, value] of [["HideToolbar", hideViewerToolbar], ["HideMenubar", hideViewerMenubar], ["HideWindowUI", hideViewerWindowControls], ["FitWindow", resizeWindowToInitialPage], ["CenterWindow", centerWindow]] as const) {
    if (value === true || value === "true") {
      dictSet(preferences, key, {kind: "boolean", value: true});
      dictSet(catalog, "ViewerPreferences", preferences);
      changed = true;
    } else if (dictGet(preferences, key)) {
      dictDelete(preferences, key);
      changed = true;
    }
  }
  if (fullScreen) {
    const pageMode = dictGet(catalog, "PageMode");
    dictSet(preferences, "NonFullScreenPageMode", pageMode?.kind === "name" && (pageMode.decoded === "UseOutlines" || pageMode.decoded === "UseThumbs") ? pageMode : cosName("UseNone"));
    dictSet(catalog, "ViewerPreferences", preferences);
    dictSet(catalog, "PageMode", cosName("FullScreen"));
    changed = true;
  } else {
    if (dictGet(preferences, "NonFullScreenPageMode")) {
      dictDelete(preferences, "NonFullScreenPageMode");
      changed = true;
    }
    const pageMode = dictGet(catalog, "PageMode");
    if (pageMode?.kind === "name" && pageMode.decoded === "FullScreen") {
      dictDelete(catalog, "PageMode");
      changed = true;
    }
  }
  if (writerPageGeometry || filterOptions) {
    if (Number.isInteger(openingIndex) && openingIndex >= 0 && openingIndex < pdfDoc.pageCount) {
      const page = pdfDoc.getPage(openingIndex);
      const destination = pdfOpeningDestination(magnification, zoom, page.ref, writerPageGeometry ? Math.trunc(page.height * 1000) / 1000 : page.height);
      if (destination) {dictSet(catalog, "OpenAction", destination); changed = true;}
    } else {dictDelete(catalog, "OpenAction"); changed = true;}
  }
  if (!pdfaPart(filterOptions)) {
    for (const object of [...pdfDoc.cos.objects.values()]) {
      if (object.value.kind !== "dict" || dictGet(object.value, "FontDescriptor")) continue;
      const name = dictGet(object.value, "BaseFont"), type = dictGet(object.value, "Type");
      if (type?.kind !== "name" || type.decoded !== "Font" || name?.kind !== "name") continue;
      const font = courierPdfFont(pdfDoc.cos, name.decoded);
      if (font) {pdfDoc.cos.setObject(object.objectNumber, font); changed = true;}
    }
  }
  const encrypt = pdfEncryption(filterOptions);
  return changed || encrypt ? pdfDoc.save({encrypt}) : bytes;
}
