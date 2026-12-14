PRAGMA foreign_keys=OFF;
BEGIN TRANSACTION;
CREATE TABLE entries(net INTEGER, tax INTEGER GENERATED ALWAYS AS(net/10) STORED);
INSERT INTO "entries" ("net") VALUES (70);
CREATE TABLE mixed(first INTEGER AS(net+1) STORED, net INTEGER, tax INTEGER AS(net/10) STORED, "select" TEXT, last INTEGER AS(net+2) STORED);
INSERT INTO "mixed" ("net", "select") VALUES (70, 'O''Brien');
INSERT INTO "mixed" ("net", "select") VALUES (NULL, NULL);
COMMIT;
