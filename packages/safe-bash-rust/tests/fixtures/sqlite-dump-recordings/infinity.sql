PRAGMA foreign_keys=OFF;
BEGIN TRANSACTION;
CREATE TABLE readings(v REAL, label TEXT);
INSERT INTO "readings" ("v", "label") VALUES (9.0e+999, 'inf');
INSERT INTO "readings" ("v", "label") VALUES (-9.0e+999, '-inf');
INSERT INTO "readings" ("v", "label") VALUES (12.5, '12.5');
INSERT INTO "readings" ("v", "label") VALUES (NULL, 'NULL');
COMMIT;
