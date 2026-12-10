package dispatcher

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"testing"
)

func TestMaintenanceBlocksOffer(t *testing.T) {
	s, _, _ := openTest(t)
	site := testSite(t, s, 4)
	p, session := testDevice(t, s)
	submit(t, s, site)
	owner := AdminActor{ID: "o", Role: "OWNER"}
	if _, e := s.SetMaintenance(testContext, owner, true); e != nil {
		t.Fatal(e)
	}
	got, e := s.Offer(testContext, p, session)
	if e != nil {
		t.Fatal(e)
	}
	if got != nil {
		t.Fatal("maintenance must not offer work")
	}
	if _, e := s.SetMaintenance(testContext, owner, false); e != nil {
		t.Fatal(e)
	}
	offer(t, s, p, session)
}

func TestAdminUpdatePrepareWaitsForRunningJobAndStaysIdempotent(t *testing.T) {
	srv, s := adminServer(t)
	site := testSite(t, s, 1)
	p, session := testDevice(t, s)
	submit(t, s, site)
	o := offer(t, s, p, session)
	if _, e := s.Accept(testContext, p, session, o.Fence, UUID()); e != nil {
		t.Fatal(e)
	}
	owner, sess := login(t, srv, "owner", "owner-password-1")
	csrf := sess["csrfToken"].(string)
	for i := 0; i < 2; i++ {
		resp := adminDo(t, owner, "POST", srv.URL+"/api/v2/admin/update-prepare", csrf, map[string]any{})
		if resp.StatusCode != 200 {
			t.Fatalf("prepare %d: %d", i, resp.StatusCode)
		}
		var prepared struct {
			Ops OpsStatus `json:"ops"`
		}
		if e := json.NewDecoder(resp.Body).Decode(&prepared); e != nil {
			t.Fatal(e)
		}
		resp.Body.Close()
		if prepared.Ops.UpdatePreparation != "waiting" || prepared.Ops.UpdateReady {
			t.Fatalf("repeated prepare must stay waiting: %+v", prepared.Ops)
		}
	}
	if e := s.AdvanceUpdatePreparation(testContext); e != nil {
		t.Fatal(e)
	}
	st, e := s.OpsStatus(testContext)
	if e != nil || st.UpdatePreparation != "waiting" || len(st.Backups) != 0 {
		t.Fatalf("running job must delay the backup: %+v %v", st, e)
	}
	if e := s.Fail(testContext, p, session, o.Fence, APIError{Code: "TEST_FINISHED", Message: "done", Permanent: true}); e != nil {
		t.Fatal(e)
	}
	for i := 0; i < 2; i++ {
		if e := s.AdvanceUpdatePreparation(testContext); e != nil {
			t.Fatal(e)
		}
	}
	resp := adminDo(t, owner, "GET", srv.URL+"/api/v2/admin/ops", "", nil)
	if resp.StatusCode != 200 {
		t.Fatal(resp.Status)
	}
	var live OpsStatus
	if e := json.NewDecoder(resp.Body).Decode(&live); e != nil {
		t.Fatal(e)
	}
	resp.Body.Close()
	if !live.UpdateReady || !live.Maintenance || len(live.Backups) != 1 {
		t.Fatalf("expected one ready backup after completion: %+v", live)
	}
}

func TestOperatorCannotSnapshot(t *testing.T) {
	s, _, _ := openTest(t)
	_, e := s.AdminSnapshot(testContext, AdminActor{ID: "op", Role: "OPERATOR"}, 7)
	var api *APIError
	if !errors.As(e, &api) || api.Status != 403 {
		t.Fatalf("got %v", e)
	}
}

func TestPrepareUpdateWaitsForOutstandingAssignmentAndSurvivesRestart(t *testing.T) {
	s, _, dbPath := openTest(t)
	device, session := testDevice(t, s)
	submit(t, s, testSite(t, s, 4))
	assignment := offer(t, s, device, session)
	owner := AdminActor{ID: "o", Role: "OWNER"}
	if _, err := s.PrepareUpdate(testContext, owner); err != nil {
		t.Fatal(err)
	}
	if err := s.AdvanceUpdatePreparation(testContext); err != nil {
		t.Fatal(err)
	}
	st, err := s.OpsStatus(testContext)
	if err != nil || st.UpdatePreparation != "waiting" || st.UpdateReady || len(st.Backups) != 0 {
		t.Fatalf("outstanding offer must delay backup: %+v %v", st, err)
	}
	if err := s.Decline(testContext, device, session, assignment.Fence); err != nil {
		t.Fatal(err)
	}
	config := s.config
	if err := s.Close(); err != nil {
		t.Fatal(err)
	}
	reopened, err := Open(dbPath, config)
	if err != nil {
		t.Fatal(err)
	}
	defer reopened.Close()
	for i := 0; i < 2; i++ {
		if err := reopened.AdvanceUpdatePreparation(testContext); err != nil {
			t.Fatal(err)
		}
		if _, err := reopened.PrepareUpdate(testContext, owner); err != nil {
			t.Fatal(err)
		}
	}
	st, err = reopened.OpsStatus(testContext)
	if err != nil || !st.UpdateReady || !st.Maintenance || len(st.Backups) != 1 {
		t.Fatalf("expected one backup and paused issuance: %+v %v", st, err)
	}
	st, err = reopened.SetMaintenance(testContext, owner, false)
	if err != nil || st.UpdateReady || st.UpdatePreparation != "" {
		t.Fatalf("resuming must clear preparation: %+v %v", st, err)
	}
}

func TestBackupRestoreRotatesEpoch(t *testing.T) {
	s, _, _ := openTest(t)
	old := s.Epoch()
	path, e := s.Snapshot(testContext, 7)
	if e != nil {
		t.Fatal(e)
	}
	if _, e := os.Stat(path); e != nil {
		t.Fatal(e)
	}
	s.Close()
	target := filepath.Join(t.TempDir(), "restored.db")
	epoch, e := RestoreDatabase(target, path, DefaultConfig())
	if e != nil {
		t.Fatal(e)
	}
	if epoch == "" || epoch == old {
		t.Fatalf("restore must rotate epoch, old=%s new=%s", old, epoch)
	}
	reopened, e := Open(target, DefaultConfig())
	if e != nil {
		t.Fatal(e)
	}
	t.Cleanup(func() { _ = reopened.Close() })
	if reopened.Epoch() != epoch {
		t.Fatal("restored epoch did not persist")
	}
	st, e := reopened.OpsStatus(testContext)
	if e != nil {
		t.Fatal(e)
	}
	if !st.Maintenance || st.RestoreGeneration < 1 {
		t.Fatalf("%+v", st)
	}
}
