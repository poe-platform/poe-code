PRAGMA foreign_keys=OFF;
BEGIN TRANSACTION;
CREATE TABLE invoices(code TEXT UNIQUE);
INSERT INTO "invoices" ("code") VALUES ('paid-7');
CREATE TABLE ledger(id INTEGER PRIMARY KEY, code TEXT NOT NULL DEFAULT 'pending', amount INTEGER CHECK(amount >= 0), UNIQUE(code, amount));
;
;
COMMIT;
