PRAGMA foreign_keys=OFF;
BEGIN TRANSACTION;
CREATE TABLE invoices(code TEXT UNIQUE);
INSERT INTO "invoices" ("code") VALUES ('paid-7');
;
COMMIT;
