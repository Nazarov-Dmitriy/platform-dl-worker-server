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

func fullDeviceCaps() []Capability {
	model := generationTestModel("full-device")
	return []Capability{
		{Code: "media.transcode", RecognitionLanguages: []string{}, TranslationDirections: []Pair{}, Formats: []string{"hls"}, Availability: "ONLINE", ProfilePolicies: []string{"X264_EXACT"}},
		{Code: "media.transcribe", RecognitionLanguages: []string{"ru"}, TranslationDirections: []Pair{}, AutoDetect: true, Formats: []string{"text"}, Availability: "ONLINE", ProfilePolicies: []string{}},
		{Code: "media.subtitles", RecognitionLanguages: []string{"ru"}, TranslationDirections: []Pair{}, AutoDetect: true, Formats: []string{"vtt"}, Availability: "ONLINE", ProfilePolicies: []string{}, InputKinds: []string{"video"}},
		generationTestCaps(model)[0],
		socialCaps()[0],
		{Code: "social.prepare.video", RecognitionLanguages: []string{}, TranslationDirections: []Pair{}, Formats: []string{"mp4"}, Availability: "ONLINE", ProfilePolicies: []string{}},
	}
}

func TestAdminDeviceListAcceptsFiveOperationsIncludingSocial(t *testing.T) {
	srv, s := adminServer(t)
	device, e := s.CreateDevice(testContext, "pc", fullDeviceCaps())
	if e != nil {
		t.Fatal(e)
	}
	owner, _ := login(t, srv, "owner", "owner-password-1")
	resp := adminDo(t, owner, "GET", srv.URL+"/api/v2/admin/devices", "", nil)
	defer resp.Body.Close()
	if resp.StatusCode != 200 {
		t.Fatalf("list devices %d", resp.StatusCode)
	}
	var page struct {
		Items []struct {
			ID           string       `json:"id"`
			Capabilities []Capability `json:"capabilities"`
		} `json:"items"`
	}
	if e := json.NewDecoder(resp.Body).Decode(&page); e != nil {
		t.Fatal(e)
	}
	if len(page.Items) != 1 || page.Items[0].ID != device.ID || len(page.Items[0].Capabilities) != 6 {
		t.Fatalf("%+v", page)
	}
}

func TestSiteCapabilitiesIncludeSocialPublish(t *testing.T) {
	s, _, _ := openTest(t)
	site, e := s.CreateSite(testContext, "social-site", 1, []string{
		"media.transcode", "media.transcribe", "media.subtitles", "media.generate", "social.publish.video",
	})
	if e != nil {
		t.Fatal(e)
	}
	body, e := s.Capabilities(testContext, site.ID)
	if e != nil {
		t.Fatal(e)
	}
	ops := body["operations"].([]Capability)
	if len(ops) != 6 || ops[4].Code != "social.publish.video" || ops[5].Code != "social.prepare.video" {
		t.Fatalf("%+v", ops)
	}
}

func TestSocialCropRequiresCropCapableProcessor(t *testing.T) {
	var job JobRequest
	if err := json.Unmarshal(readFixture(t, "valid/job-social-prepare.json").Value, &job); err != nil {
		t.Fatal(err)
	}
	job.Params = json.RawMessage(`{"quality":"MEDIUM","crop":{"x":200,"y":0,"width":720,"height":720,"format":"1:1"}}`)
	v, err := NewValidator()
	if err != nil {
		t.Fatal(err)
	}
	if _, _, _, err := v.Request(encode(job)); err != nil {
		t.Fatal(err)
	}
	capabilities := []Capability{{Code: job.Type, Availability: "ONLINE", Formats: []string{"mp4"}}}
	if compatible(job, capabilities, true) {
		t.Fatal("crop assigned to a processor that could ignore it")
	}
	capabilities[0].Formats = append(capabilities[0].Formats, "mp4-crop")
	if !compatible(job, capabilities, true) {
		t.Fatal("crop rejected by a compatible processor")
	}
}

func TestSocialPrepareUsesTranscodeSiteGrant(t *testing.T) {
	s, _, _ := openTest(t)
	site, e := s.CreateSite(testContext, "social-prep", 1, []string{"media.transcode"})
	if e != nil {
		t.Fatal(e)
	}
	caps := []Capability{{
		Code: "social.prepare.video", RecognitionLanguages: []string{}, TranslationDirections: []Pair{},
		AutoDetect: false, Formats: []string{"mp4", "mp4-crop"}, Availability: "ONLINE", ProfilePolicies: []string{},
	}}
	d, e := s.CreateDevice(testContext, "pc", caps)
	if e != nil {
		t.Fatal(e)
	}
	if _, _, e = s.IssueToken(testContext, "DEVICE", d.ID); e != nil {
		t.Fatal(e)
	}
	var job JobRequest
	if e = json.Unmarshal(readFixture(t, "valid/job-social-prepare.json").Value, &job); e != nil {
		t.Fatal(e)
	}
	job.ID = UUID()
	view, created, e := s.Submit(testContext, site.ID, encode(job))
	if e != nil || !created || view.Status != "QUEUED" {
		t.Fatalf("submit: %v created=%v status=%s err=%v", e, created, view.Status, view.Error)
	}
	catalog, e := s.Capabilities(testContext, site.ID)
	if e != nil {
		t.Fatal(e)
	}
	ops := catalog["operations"].([]Capability)
	for _, op := range ops {
		if op.Code == "social.prepare.video" && contains(op.Formats, "mp4-crop") {
			return
		}
	}
	t.Fatalf("crop capability missing from site catalog: %v", ops)
}
