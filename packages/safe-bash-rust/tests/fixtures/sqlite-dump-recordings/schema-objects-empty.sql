PRAGMA foreign_keys=OFF;
BEGIN TRANSACTION;
CREATE TABLE invoices(id INTEGER);
CREATE TABLE posting_log(id INTEGER);
CREATE UNIQUE INDEX invoice_id ON invoices(id);
CREATE VIEW posted AS SELECT id FROM posting_log;
CREATE TRIGGER record_post AFTER INSERT ON invoices BEGIN INSERT INTO posting_log VALUES(NEW.id); END;
COMMIT;
