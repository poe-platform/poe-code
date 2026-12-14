PRAGMA foreign_keys=OFF;
BEGIN TRANSACTION;
CREATE TABLE accounts(id INTEGER PRIMARY KEY);
INSERT INTO "accounts" ("id") VALUES (1);
INSERT INTO "accounts" ("id") VALUES (2);
INSERT INTO "accounts" ("id") VALUES (3);
CREATE TABLE invoices(id INTEGER PRIMARY KEY, code TEXT COLLATE NOCASE NOT NULL UNIQUE, amount INTEGER DEFAULT 7 CHECK(amount > 0), FOREIGN KEY(id) REFERENCES accounts(id)) WITHOUT ROWID;
INSERT INTO "invoices" ("id", "code", "amount") VALUES (1, 'paid-7', 7);
COMMIT;
