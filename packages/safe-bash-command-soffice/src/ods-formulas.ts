import type { FormatProvider } from "@poe-code/spreadsheet-engine/codecs/types";
import { recalculateWorkbook } from "@poe-code/spreadsheet-engine/formulas/recalculation";
import { calcOdsValues } from "./ods-values.js";
import { xlsxPhotosToOds } from "./xlsx-ods-photos.js";

/** Scalar sources stay retained; formula-bearing sources already require a workbook. */
export const calcOdsFormat: FormatProvider = { ...calcOdsValues, services: calcOdsValues.services.map(service => service.direction !== "read" ? {
  ...service,
  async *writeStream(book, options, context, selection) {
    yield* service.writeStream!(xlsxPhotosToOds(book, context), options, context, selection);
  },
  async *writeWorkbookSource(source, options, context, selection) {
    yield* service.writeWorkbookSource!({ ...source, metadata: xlsxPhotosToOds(source.metadata, context) }, options, context, selection);
  }
} : {
  ...service,
  async read(bytes, context) { return recalculateWorkbook(await service.read!(bytes, context), context, { force: true, dialect: "calc" }); },
  async readSource(source, context) { return recalculateWorkbook(await service.readSource!(source, context), context, { force: true, dialect: "calc" }); },
  async readWorkbookSource(source, context) {
    const book = await service.readWorkbookSource!(source, context);
    return book && !("metadata" in book) ? recalculateWorkbook(book, context, { force: true, dialect: "calc" }) : book;
  }
}) };
