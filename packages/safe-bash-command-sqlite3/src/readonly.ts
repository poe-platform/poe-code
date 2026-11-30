import {splitSqlStatements, tokenizeSql, type QueryResultSet} from "./engine.js";

// The catalog is read from the connection so injected engines use the same
// temp-before-main lookup as the built-in engine. Rows are type,name,tbl_name,sql.
export function isTemporaryWrite(sql: string, catalog: QueryResultSet["rows"], active = new Set<string>()): boolean {
  const tokens = tokenizeSql(sql);
  const word = (index: number) => tokens[index]?.type === "word" ? tokens[index]!.raw.toUpperCase() : "";
  let depth = 0, i = 0;
  for (; i < tokens.length; i++) {
    if (tokens[i]!.raw === "(") depth++;
    else if (tokens[i]!.raw === ")") depth--;
    else if (depth === 0 && ["CREATE", "DROP", "ALTER", "INSERT", "REPLACE", "UPDATE", "DELETE", "PRAGMA", "VACUUM", "REINDEX", "ANALYZE", "SELECT", "VALUES", "EXPLAIN"].includes(word(i))) break;
  }
  const operation = word(i++);
  if (["SELECT", "VALUES", "EXPLAIN"].includes(operation)) return true;
  let kind = "", temporary = false;
  if (operation === "CREATE") {
    if (["TEMP", "TEMPORARY"].includes(word(i))) {temporary = true; i++;}
    if (["UNIQUE", "VIRTUAL"].includes(word(i))) i++;
    kind = word(i++);
    if (word(i) === "IF") i += 3;
  } else if (operation === "DROP" || operation === "ALTER") {
    kind = word(i++);
    if (word(i) === "IF") i += 2;
  } else if (["INSERT", "REPLACE", "UPDATE", "DELETE"].includes(operation)) {
    if (word(i) === "OR") i += 2;
    if (["INTO", "FROM"].includes(word(i))) i++;
  } else return false;

  let name = tokens[i++]?.value.toLowerCase() ?? "";
  let schema: string | undefined;
  if (tokens[i]?.raw === ".") {
    schema = name;
    name = tokens[++i]?.value.toLowerCase() ?? "";
    i++;
  }
  if (schema !== undefined && schema !== "temp") return false;
  if (operation === "CREATE") {
    if (temporary || schema === "temp") return true;
    if (!["INDEX", "TRIGGER"].includes(kind)) return false;
    while (i < tokens.length && word(i) !== "ON") i++;
    name = tokens[++i]?.value.toLowerCase() ?? "";
    if (tokens[i + 1]?.raw === ".") {
      if (name !== "temp") return false;
      name = tokens[i + 2]?.value.toLowerCase() ?? "";
    }
    return catalog.some(([type, entry]) => type === "table" && typeof entry === "string" && entry.toLowerCase() === name);
  }
  const object = catalog.find(([type, entry]) => typeof entry === "string" && entry.toLowerCase() === name &&
    (kind ? typeof type === "string" && type.toUpperCase() === kind : type === "table" || type === "view"));
  if (!object) return schema === "temp"; // Let the engine report a missing temp object.
  if (kind) return true;

  // Preparing a write also prepares its triggers. Reject indirect main writes
  // before executing any rows, including for an injected writable connection.
  const event = operation === "REPLACE" ? "INSERT" : operation;
  const upsert = event === "INSERT" && tokens.some((_, index) => word(index) === "DO" && word(index + 1) === "UPDATE");
  for (const [type, trigger, table, source] of catalog) {
    if (type !== "trigger" || typeof trigger !== "string" || typeof table !== "string" || table.toLowerCase() !== name || typeof source !== "string") continue;
    if (active.has(trigger)) continue;
    const body = tokenizeSql(source);
    const on = body.findIndex(token => token.raw.toUpperCase() === "ON");
    if (!body.slice(0, on).some(token => (token.raw.toUpperCase() === event || upsert && token.raw.toUpperCase() === "UPDATE"))) continue;
    const begin = body.findIndex(token => token.raw.toUpperCase() === "BEGIN");
    let end = body.length - 1;
    while (end > begin && body[end]!.raw.toUpperCase() !== "END") end--;
    active.add(trigger);
    const statements = splitSqlStatements(body.slice(begin + 1, end).map(token => token.raw).join(" "));
    if (!statements.every(statement => isTemporaryWrite(statement, catalog, active))) return false;
    active.delete(trigger);
  }
  return true;
}
