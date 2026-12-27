PRAGMA foreign_keys=OFF;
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
INSERT INTO transfers_new SELECT * FROM transfers;
DROP TABLE transfers;
ALTER TABLE transfers_new RENAME TO transfers;
CREATE INDEX transfers_job ON transfers(job_seq, status);
PRAGMA foreign_keys=ON;
INSERT INTO schema_migrations(version) VALUES(12);
