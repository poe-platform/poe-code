import type { OpBackendRequest } from "./types.js";

type Row = Record<string, unknown>;
type Column = readonly [label: string, key: string];

const identity: readonly Column[] = [["ID", "id"], ["Name", "name"]];
const user: readonly Column[] = [...identity, ["Email", "email"], ["State", "state"], ["Type", "type"]];
const itemList: readonly Column[] = [["ID", "id"], ["Title", "title"], ["Favorite", "favorite"], ["Vault", "vault"], ["Category", "category"], ["Created", "created_at"], ["Edited", "updated_at"]];
const listColumns: Readonly<Record<string, readonly Column[]>> = {
  vault: identity,
  group: identity,
  user,
  "group user": [...user, ["Role", "role"]],
  "vault user": [...user, ["Permissions", "permissions"]],
  "vault group": [...identity, ["Permissions", "permissions"]],
  account: [["URL", "url"], ["Email", "email"], ["User ID", "user_uuid"]],
  document: [["ID", "id"], ["Title", "title"], ["Favorite", "favorite"], ["Size", "size"], ["Vault", "vault"], ["Created", "created_at"], ["Edited", "updated_at"]],
  "connect server": [...identity, ["State", "state"], ["Created", "created_at"], ["Creator ID", "creator_id"], ["Tokens Version", "tokens_version"]],
};
const detailColumns: Readonly<Record<string, readonly Column[]>> = {
  item: [["ID", "id"], ["Title", "title"], ["Version", "version"], ["Vault", "vault"], ["Created", "created_at"], ["Updated", "updated_at"], ["Category", "category"], ["Favorite", "favorite"], ["Tags", "tags"]],
  vault: [...identity, ["Description", "description"], ["Type", "type"], ["Attribute version", "attribute_version"], ["Content version", "content_version"], ["Items", "items"], ["Created", "created_at"], ["Updated", "updated_at"]],
  group: [...identity, ["Description", "description"], ["Created", "created_at"], ["Updated", "updated_at"]],
  user: [...user, ["Created", "created_at"], ["Updated", "updated_at"], ["Last Authentication", "last_auth_at"], ["Expires", "expires_at"]],
  account: [...identity, ["Domain", "domain"], ["Type", "type"], ["State", "state"], ["Created", "created_at"]],
  whoami: [["URL", "url"], ["Email", "email"], ["User ID", "user_uuid"], ["User Type", "user_type"]],
};

function record(value: unknown): value is Row {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function text(value: unknown): string {
  if (value === undefined || value === null) return "";
  if (Array.isArray(value)) return value.map(text).join(", ");
  if (record(value)) return text(value.name ?? value.title ?? value.id);
  return String(value);
}

function cell(row: Row, key: string, iso: boolean): string {
  const value = row[key];
  if (key.endsWith("_at") && typeof value === "string") {
    const date = new Date(value);
    if (Number.isFinite(date.getTime())) {
      if (iso) return date.toISOString().split(".000Z").join("Z");
      const month = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][date.getUTCMonth()];
      const hour = date.getUTCHours();
      return `${month} ${String(date.getUTCDate()).padStart(2, "0")}, ${date.getUTCFullYear()} ${hour % 12 || 12}:${String(date.getUTCMinutes()).padStart(2, "0")} ${hour < 12 ? "AM" : "PM"}`;
    }
  }
  return text(value);
}

function table(rows: readonly Row[], columns: readonly Column[], iso: boolean): string {
  if (!rows.length) return "";
  const values = [columns.map(([label]) => label.toUpperCase()), ...rows.map(row => columns.map(([, key]) => cell(row, key, iso)))];
  const widths = columns.map((_, index) => values.reduce((width, row) => Math.max(width, row[index]!.length), 0) + 4);
  return values.map(row => row.map((value, index) => index === row.length - 1 ? value : value.padEnd(widths[index]!)).join("")).join("\n") + "\n";
}

function details(row: Row, columns: readonly Column[], iso: boolean, item: boolean): string {
  const entries = columns.filter(([, key]) => row[key] !== undefined).map(([label, key]) => [`${label}:`, cell(row, key, iso)]);
  if (item) {
    for (const url of Array.isArray(row.urls) ? row.urls : []) if (record(url)) entries.push(["URL:", text(url.href)]);
    for (const field of Array.isArray(row.fields) ? row.fields : []) {
      if (!record(field)) continue;
      const section = record(field.section) ? text(field.section.label ?? field.section.id) : "";
      entries.push([`${section ? `${section}.` : ""}${text(field.label ?? field.id)}:`, text(field.value)]);
    }
    for (const file of Array.isArray(row.files) ? row.files : []) if (record(file)) entries.push(["File:", text(file.name)]);
  }
  if (!entries.length) return "";
  const width = entries.reduce((max, [label]) => Math.max(max, label!.length), 0) + 4;
  return entries.map(([label, value]) => `${label!.padEnd(width)}${value!.split("\n").join(`\n${" ".repeat(width)}`)}`).join("\n") + "\n";
}

export function renderOpHumanOutput(value: unknown, { resource, action, flags }: OpBackendRequest): string {
  const iso = flags["iso-timestamps"] === true;
  if (Array.isArray(value)) {
    if (!value.length) return "";
    if (resource === "item template" && action === "list" && value.every(entry => typeof entry === "string")) return value.join("\n") + "\n";
    if (value.every(record)) {
      if (action === "list") {
        let columns = listColumns[resource];
        if (resource === "item") columns = flags.long === true ? itemList : itemList.filter(([, key]) => ["id", "title", "vault", "updated_at"].includes(key));
        if (resource === "account" && value.some(row => row.shorthand)) columns = [["Shorthand", "shorthand"], ...listColumns.account!];
        if (columns) return table(value, columns, iso);
      } else {
        const columns = detailColumns[resource];
        if (columns) return value.map(row => details(row, columns, iso, resource === "item")).join("\n");
      }
    }
  } else if (record(value)) {
    const columns = detailColumns[resource];
    if (columns) return details(value, columns, iso, resource === "item");
  }
  // Host extensions and templates keep their structured payload rather than
  // treating arbitrary property names as a native display schema.
  return `${JSON.stringify(value, null, 2)}\n`;
}
