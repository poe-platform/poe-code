PRAGMA foreign_keys=OFF;
BEGIN TRANSACTION;
CREATE TABLE invoices(code TEXT UNIQUE);
CREATE TABLE ledger(id INTEGER PRIMARY KEY, code TEXT NOT NULL DEFAULT 'pending', amount INTEGER CHECK(amount >= 0), UNIQUE(code, amount));
;
;
COMMIT;
