package dispatcher

import (
	"encoding/json"
	"strings"
	"testing"
)

func TestTranscribeSourceAndLanguageRules(t *testing.T) {
	for _, ct := range []string{"audio/mpeg", "audio/ogg; codecs=opus", "audio/webm", "video/webm", "video/mp4"} {
		if e := validateTranscribeSource(Source{Kind: "FILE", ContentType: ct}); e != nil {
			t.Fatalf("%s: %v", ct, e)
		}
	}
	if e := validateTranscribeSource(Source{Kind: "HLS", ContentType: "audio/mpeg"}); e == nil {
		t.Fatal("hls accepted")
	} else {
		wantError(t, e, "INVALID_SOURCE")
	}
	if e := validateTranscribeSource(Source{Kind: "FILE", ContentType: "text/vtt"}); e == nil {
		t.Fatal("vtt accepted")
	} else {
		wantError(t, e, "INVALID_SOURCE")
	}
	if e := validateTranscribeSource(Source{Kind: "FILE", ContentType: "image/png"}); e == nil {
		t.Fatal("image accepted")
	} else {
		wantError(t, e, "INVALID_SOURCE")
	}
	if recognitionLanguageAllowed("auto") && recognitionLanguageAllowed("ru") && recognitionLanguageAllowed("yue") {
	} else {
		t.Fatal("catalog languages rejected")
	}
	if recognitionLanguageAllowed("xx") {
		t.Fatal("unknown language accepted")
	}
}

func validateTranscribeSource(src Source) error {
	return validateTranscribeRequest(JobRequest{Source: src, Params: json.RawMessage(`{"sourceLanguage":"auto","mode":"AUTO"}`)})
}

func TestSubmitRejectsUnknownTranscribeLanguage(t *testing.T) {
	s, _, _ := openTest(t)
	site := testSite(t, s, 1)
	var job map[string]any
	if e := json.Unmarshal(readFixture(t, "valid/job-audio.json").Value, &job); e != nil {
		t.Fatal(e)
	}
	job["id"] = UUID()
	job["params"] = map[string]any{"sourceLanguage": "xx", "mode": "AUTO"}
	_, _, e := s.Submit(testContext, site.ID, encode(job))
	wantError(t, e, "UNSUPPORTED_LANGUAGE")
}

func TestTranscribeDoesNotMixSubtitleArtifacts(t *testing.T) {
	s, _, _ := openTest(t)
	site := testSite(t, s, 1)
	caps := []Capability{{
		Code: "media.transcribe", RecognitionLanguages: []string{"en", "ru"},
		TranslationDirections: []Pair{}, AutoDetect: true, Formats: []string{"text"},
		Availability: "ONLINE", ProfilePolicies: []string{},
	}}
	d, e := s.CreateDevice(testContext, "audio", caps)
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
	session, e := s.Connect(testContext, p, caps, testUsage(), nil)
	if e != nil {
		t.Fatal(e)
	}
	var job map[string]any
	if e = json.Unmarshal(readFixture(t, "valid/job-audio.json").Value, &job); e != nil {
		t.Fatal(e)
	}
	job["id"] = UUID()
	if _, created, e := s.Submit(testContext, site.ID, encode(job)); e != nil || !created {
		t.Fatal(e)
	}
	o := offer(t, s, p, session)
	if _, e = s.Accept(testContext, p, session, o.Fence, UUID()); e != nil {
		t.Fatal(e)
	}
	bad := transcribeArtifact(o.Fence, true)
	if e = s.ProposeArtifact(testContext, p, session, o.Fence, o.JobID, bad); e == nil {
		t.Fatal("subtitle files accepted on transcribe")
	} else {
		wantError(t, e, "INVALID_REQUEST")
	}
	good := transcribeArtifact(o.Fence, false)
	if e = s.ProposeArtifact(testContext, p, session, o.Fence, o.JobID, good); e != nil {
		t.Fatal(e)
	}
}

func transcribeArtifact(f Fence, withSubtitles bool) Artifact {
	files := []ArtifactFile{{
		Path: "transcript.txt", Bytes: 12, SHA256: strings.Repeat("a", 64),
		ContentType: "text/plain", Kind: "TRANSCRIPT", Language: "en",
	}}
	steps := []Step{{Name: "transcript", Language: "en", Status: "SUCCEEDED"}}
	if withSubtitles {
		files = append(files, ArtifactFile{
			Path: "subtitles/en.vtt", Bytes: 80, SHA256: strings.Repeat("e", 64),
			ContentType: "text/vtt", Kind: "SUBTITLE", Language: "en",
		})
		steps = append(steps, Step{Name: "subtitles", Language: "en", Status: "SUCCEEDED"})
	}
	man := Manifest{Files: files, Steps: steps, DetectedLanguage: "en"}
	canonical, _ := canonicalTransform(encode(man))
	return Artifact{ID: UUID(), ManifestSHA256: digest(canonical), Fence: f, Manifest: man}
}

func TestWhisperCatalogOperationsAreNotReleaseGated(t *testing.T) {
	s, _, _ := openTest(t)
	models, e := s.Models(testContext)
	if e != nil {
		t.Fatal(e)
	}
	found := false
	for _, m := range models {
		if m.Purpose != "RECOGNITION" {
			continue
		}
		found = true
		if !contains(modelOperations(m), "media.transcribe") {
			t.Fatalf("%s missing transcribe: %v", m.ID, m.Operations)
		}
	}
	if !found {
		t.Fatal("no recognition models")
	}
	legacy := modelOperations(ModelEntry{Purpose: "RECOGNITION"})
	if !contains(legacy, "media.transcribe") {
		t.Fatal(legacy)
	}
}
