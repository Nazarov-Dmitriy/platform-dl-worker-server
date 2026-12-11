package dispatcher

import "strings"

func transcribeContentTypeAllowed(raw string) bool {
	ct := strings.ToLower(strings.TrimSpace(strings.Split(raw, ";")[0]))
	if strings.HasPrefix(ct, "audio/") {
		return true
	}
	return contains([]string{"application/ogg", "video/webm", "video/mp4", "video/quicktime"}, ct)
}

func recognitionLanguageAllowed(lang string) bool {
	if lang == "" || lang == "auto" {
		return true
	}
	return contains(whisperLanguages, lang)
}

func validateTranscribeRequest(r JobRequest) error {
	if r.Source.Kind == "HLS" {
		return problem(400, "INVALID_SOURCE", "Transcription needs a single audio FILE, not HLS")
	}
	if r.Source.Kind != "FILE" {
		return problem(400, "INVALID_SOURCE", "Transcription needs a FILE source")
	}
	ct := strings.ToLower(strings.TrimSpace(strings.Split(r.Source.ContentType, ";")[0]))
	if ct == "text/vtt" {
		return problem(400, "INVALID_SOURCE", "Transcription cannot use a VTT subtitle file")
	}
	if !transcribeContentTypeAllowed(r.Source.ContentType) {
		return problem(400, "INVALID_SOURCE", "Transcription source must be audio or an audio-containing media file")
	}
	p := parseSubtitleParams(r.Params)
	if !recognitionLanguageAllowed(p.SourceLanguage) {
		return problem(400, "UNSUPPORTED_LANGUAGE", "Requested language is not in the recognition catalog")
	}
	return nil
}
