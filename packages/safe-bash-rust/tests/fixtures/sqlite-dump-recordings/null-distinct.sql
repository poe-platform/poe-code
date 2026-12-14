PRAGMA foreign_keys=OFF;
BEGIN TRANSACTION;
CREATE TABLE t(n,zero,empty,word,quoted,blob);
INSERT INTO "t" ("n", "zero", "empty", "word", "quoted", "blob") VALUES (NULL, 0, '', 'NULL', 'it''s', X'00FF');
COMMIT;
