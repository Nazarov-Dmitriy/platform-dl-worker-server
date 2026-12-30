package dispatcher

import (
	"encoding/json"
	"testing"
	"time"
)

func socialCaps() []Capability {
	return []Capability{{
		Code: "social.publish.video", RecognitionLanguages: []string{}, TranslationDirections: []Pair{},
		AutoDetect: false, Formats: []string{"mp4"}, Availability: "ONLINE", ProfilePolicies: []string{},
	}}
}

func socialJob(t *testing.T) JobRequest {
	t.Helper()
	var j JobRequest
	if e := jsonUnmarshalSocial(t, &j); e != nil {
		t.Fatal(e)
	}
	j.ID = UUID()
	return j
}

func jsonUnmarshalSocial(t *testing.T, j *JobRequest) error {
	t.Helper()
	return json.Unmarshal(readFixture(t, "valid/job-social-video.json").Value, j)
}

func TestSocialPublishAcceptsTypeAndCredentialGrant(t *testing.T) {
	testSocialCredentialOutcome(t, false)
}

func TestSocialPublishDoesNotRequeueAfterCredentialGrant(t *testing.T) {
	testSocialCredentialOutcome(t, true)
}

func testSocialCredentialOutcome(t *testing.T, expire bool) {
	t.Helper()
	s, now, _ := openTest(t)
	site, e := s.CreateSite(testContext, "social", 1, []string{"social.publish.video"})
	if e != nil {
		t.Fatal(e)
	}
	d, e := s.CreateDevice(testContext, "pc", socialCaps())
	if e != nil {
		t.Fatal(e)
	}
	_, token, e := s.IssueToken(testContext, "DEVICE", d.ID)
	if e != nil {
		t.Fatal(e)
	}
	p, e := s.Authenticate(testContext, token, "DEVICE")
	if e != nil {
		t.Fatal(e)
	}
	session, e := s.Connect(testContext, p, socialCaps(), testUsage(), nil)
	if e != nil {
		t.Fatal(e)
	}
	job := socialJob(t)
	view, created, e := s.Submit(testContext, site.ID, encode(job))
	if e != nil || !created || view.Status != "QUEUED" {
		t.Fatalf("submit: %v created=%v status=%s", e, created, view.Status)
	}
	o := offer(t, s, p, session)
	if o.Job.Type != "social.publish.video" {
		t.Fatalf("offer type %s", o.Job.Type)
	}
	if _, e := s.Accept(testContext, p, session, o.Fence, UUID()); e != nil {
		t.Fatal(e)
	}
	if e := s.RequestSource(testContext, p, session, o.Fence, o.JobID); e != nil {
		t.Fatal(e)
	}
	if e := s.RequestCredential(testContext, p, session, o.Fence, o.JobID); e != nil {
		t.Fatal(e)
	}
	page, e := s.ListTransfers(testContext, site.ID, o.JobID)
	if e != nil {
		t.Fatal(e)
	}
	requests := page["requests"].([]TransferRequest)
	if len(requests) != 2 {
		t.Fatalf("transfers: %+v", page)
	}
	var credID string
	for _, item := range requests {
		if item.Kind == "CREDENTIAL" {
			credID = item.ID
		}
	}
	if credID == "" {
		t.Fatal("missing CREDENTIAL transfer")
	}
	_, e = s.GrantTransfer(testContext, site.ID, o.JobID, encode(TransferGrant{
		ProtocolVersion: "2.0",
		RequestID:       credID,
		Fence:           o.Fence,
		Links:           []Link{},
		Credentials:     []Credential{{Name: "telegram.botToken", Value: "123:abc"}},
		Page:            0,
		LastPage:        true,
	}))
	if e != nil {
		t.Fatal(e)
	}
	if expire {
		*now = now.Add(time.Hour)
		if err := s.Expire(testContext); err != nil {
			t.Fatal(err)
		}
		got, err := s.Get(testContext, site.ID, o.JobID)
		if err != nil || got.Status != "FAILED" || got.Error == nil || got.Error.Code != "OUTCOME_UNKNOWN" {
			t.Fatalf("expired after grant: %v %+v", err, got)
		}
		return
	}
	if e := s.CompleteSocial(testContext, p, session, o.Fence, o.JobID, SocialResult{MessageID: "42", ChatID: "-100123"}); e != nil {
		t.Fatal(e)
	}
	got, e := s.Get(testContext, site.ID, o.JobID)
	if e != nil || got.Status != "SUCCEEDED" || got.Result == nil || got.Result.MessageID != "42" {
		t.Fatalf("done: %v %+v", e, got)
	}
}
