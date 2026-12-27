package dispatcher

import (
	"database/sql"
	"net/url"
	"path/filepath"
	"testing"
)

func TestCredentialMigrationKeepsExistingTransferPages(t *testing.T) {
	path := filepath.Join(t.TempDir(), "dispatcher.db")
	uriPath := filepath.ToSlash(path)
	if filepath.VolumeName(path) != "" {
		uriPath = "/" + uriPath
	}
	u := url.URL{Scheme: "file", Path: uriPath}
	q := u.Query()
	q.Add("_pragma", "busy_timeout(5000)")
	q.Add("_pragma", "foreign_keys(1)")
	u.RawQuery = q.Encode()
	db, e := sql.Open("sqlite", u.String())
	if e != nil {
		t.Fatal(e)
	}
	db.SetMaxOpenConns(1)
	for _, name := range []string{"001_core.sql", "002_device_messages.sql", "003_transfers.sql", "004_models.sql", "005_admin.sql", "006_deleted_devices.sql", "007_deleted_sites.sql", "008_device_priority.sql", "009_catalog_pins.sql", "010_catalog_seeded.sql", "011_whisper_quality_catalog.sql"} {
		raw, e := migrations.ReadFile("migrations/" + name)
		if e != nil {
			t.Fatal(e)
		}
		if _, e = db.Exec(string(raw)); e != nil {
			t.Fatalf("%s: %v", name, e)
		}
	}
	if _, e = db.Exec(`INSERT INTO sites(id,name,enabled,weight,operations) VALUES('site','s',1,1,'["media.transcode"]')`); e != nil {
		t.Fatal(e)
	}
	if _, e = db.Exec(`INSERT INTO jobs(site_id,id,fingerprint,request,view,status,created_at,updated_at) VALUES('site','job','fp',X'00',X'00','SUCCEEDED',1,1)`); e != nil {
		t.Fatal(e)
	}
	var seq int64
	if e = db.QueryRow(`SELECT seq FROM jobs WHERE id='job'`).Scan(&seq); e != nil {
		t.Fatal(e)
	}
	if _, e = db.Exec(`INSERT INTO transfers(id,job_seq,device_id,kind,assignment_id,generation,epoch,status,created_at) VALUES('tr',?,'dev','SOURCE','asg',1,'epoch','COMPLETED',1)`, seq); e != nil {
		t.Fatal(e)
	}
	if _, e = db.Exec(`INSERT INTO transfer_pages(request_id,page,last_page,mapping_fp,links,delivered) VALUES('tr',0,1,'map',X'00',1)`); e != nil {
		t.Fatal(e)
	}
	if e = db.Close(); e != nil {
		t.Fatal(e)
	}

	s, e := Open(path, DefaultConfig())
	if e != nil {
		t.Fatalf("upgrade from schema 11 with transfer pages: %v", e)
	}
	defer s.Close()
	var version, pages int
	if e = s.db.QueryRow(`SELECT max(version) FROM schema_migrations`).Scan(&version); e != nil || version != 12 {
		t.Fatalf("schema version %d: %v", version, e)
	}
	if e = s.db.QueryRow(`SELECT count(*) FROM transfer_pages WHERE request_id='tr'`).Scan(&pages); e != nil || pages != 1 {
		t.Fatalf("transfer pages lost: %d %v", pages, e)
	}
	if _, e = s.db.Exec(`INSERT INTO transfers(id,job_seq,device_id,kind,assignment_id,generation,epoch,status,created_at) VALUES('cred',?,'dev','CREDENTIAL','asg',1,'epoch','OPEN',2)`, seq); e != nil {
		t.Fatalf("credential transfer rejected: %v", e)
	}
}
