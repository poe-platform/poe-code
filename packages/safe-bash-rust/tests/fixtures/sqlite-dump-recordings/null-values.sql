PRAGMA foreign_keys=OFF;
BEGIN TRANSACTION;
CREATE TABLE invoices(id INTEGER, paid INTEGER, note TEXT);
INSERT INTO "invoices" ("id", "paid", "note") VALUES (1, NULL, 'NULL');
INSERT INTO "invoices" ("id", "paid", "note") VALUES (2, 0, '');
INSERT INTO "invoices" ("id", "paid", "note") VALUES (3, 1, 'O''Brien');
COMMIT;
