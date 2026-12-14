PRAGMA foreign_keys=OFF;
BEGIN TRANSACTION;
CREATE TABLE invoices(id INTEGER,paid INTEGER);
INSERT INTO "invoices" ("id", "paid") VALUES (1, NULL);
COMMIT;
