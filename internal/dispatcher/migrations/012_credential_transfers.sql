-- Rebuild transfers so CREDENTIAL grants are allowed. The dispatcher applies
-- each migration inside a transaction, where PRAGMA foreign_keys is a no-op.
-- Recreate transfer_pages as well: it references transfers(id), and DROP TABLE
-- transfers fails on a live database that already stored download grants.
CREATE TABLE transfers_new (
 id TEXT PRIMARY KEY,
 job_seq INTEGER NOT NULL REFERENCES jobs(seq),
 device_id TEXT NOT NULL,
 kind TEXT NOT NULL CHECK(kind IN ('SOURCE','UPLOAD','CREDENTIAL')),
 assignment_id TEXT NOT NULL,
 generation INTEGER NOT NULL,
 epoch TEXT NOT NULL,
 source_revision TEXT,
 artifact BLOB,
 status TEXT NOT NULL CHECK(status IN ('OPEN','COMPLETED','CANCELLED')),
 created_at INTEGER NOT NULL,
 UNIQUE(job_seq, kind, assignment_id)
);
INSERT INTO transfers_new SELECT id, job_seq, device_id, kind, assignment_id, generation, epoch, source_revision, artifact, status, created_at FROM transfers;
CREATE TABLE transfer_pages_new (
 request_id TEXT NOT NULL REFERENCES transfers_new(id),
 page INTEGER NOT NULL,
 last_page INTEGER NOT NULL,
 mapping_fp TEXT NOT NULL,
 links BLOB NOT NULL,
 delivered INTEGER NOT NULL DEFAULT 0,
 PRIMARY KEY(request_id, page)
);
INSERT INTO transfer_pages_new SELECT request_id, page, last_page, mapping_fp, links, delivered FROM transfer_pages;
DROP TABLE transfer_pages;
DROP TABLE transfers;
ALTER TABLE transfers_new RENAME TO transfers;
ALTER TABLE transfer_pages_new RENAME TO transfer_pages;
CREATE INDEX transfers_job ON transfers(job_seq, status);
INSERT INTO schema_migrations(version) VALUES(12);
