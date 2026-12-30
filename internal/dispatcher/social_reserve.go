package dispatcher

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"net/http"
	"regexp"
	"time"

	"github.com/google/uuid"
)

const socialReserveDelay = time.Minute

var telegramBotID = regexp.MustCompile(`^[1-9][0-9]{0,15}$`)

func (c Config) validateSocialReserve() error {
	if c.SocialReserveDeviceID == "" && c.SocialReserveBotID == "" {
		return nil
	}
	if uuid.Validate(c.SocialReserveDeviceID) != nil || !telegramBotID.MatchString(c.SocialReserveBotID) {
		return errors.New("social reserve requires both a valid device UUID and Telegram bot ID")
	}
	return nil
}

func belongsToReserveBot(request JobRequest, botID string) bool {
	if request.Type != "social.publish.video" {
		return false
	}
	var params struct {
		BotID string `json:"botId"`
	}
	return json.Unmarshal(request.Params, &params) == nil && params.BotID == botID
}

func (s *Store) botAttemptActive(tx *sql.Tx, reserveOnly bool) (bool, error) {
	var active bool
	err := tx.QueryRow(`SELECT EXISTS(
		SELECT 1 FROM assignments a JOIN jobs j ON j.seq=a.job_seq
		WHERE a.state!='CLOSED' AND json_extract(j.request,'$.type')='social.publish.video'
		AND (?=0 OR a.device_id=?)
		AND (json_extract(j.request,'$.params.botId')=? OR json_extract(j.request,'$.params.botId') IS NULL)
	)`, reserveOnly, s.config.SocialReserveDeviceID, s.config.SocialReserveBotID).Scan(&active)
	return active, err
}

func (h *HTTP) socialReserveDemand(w http.ResponseWriter, r *http.Request) {
	p, err := h.store.Authenticate(r.Context(), bearer(r), "DEVICE")
	if err != nil {
		h.failure(w, err)
		return
	}
	if p.ID != h.store.config.SocialReserveDeviceID {
		h.failure(w, problem(403, "SOCIAL_RESERVE_DISABLED", "Automatic social reserve is disabled for this device"))
		return
	}
	start, err := h.store.reserveDemand(r.Context(), p)
	if err != nil {
		h.failure(w, err)
		return
	}
	h.reply(w, 200, map[string]any{"start": start, "botId": h.store.config.SocialReserveBotID})
}

func (s *Store) reserveDemand(ctx context.Context, p Principal) (bool, error) {
	var start bool
	err := s.transaction(ctx, func(tx *sql.Tx) error {
		if err := checkDevice(tx, p, ""); err != nil {
			return err
		}
		var active bool
		if err := tx.QueryRow("SELECT EXISTS(SELECT 1 FROM assignments WHERE device_id=? AND state!='CLOSED')", p.ID).Scan(&active); err != nil {
			return err
		}
		if active {
			start = true // Allow the worker to reconcile a persisted attempt after a restart.
			return nil
		}
		botBusy, err := s.botAttemptActive(tx, false)
		if err != nil || botBusy {
			return err
		}
		var maintenance bool
		if err := tx.QueryRow("SELECT EXISTS(SELECT 1 FROM metadata WHERE key='maintenance' AND value='1')").Scan(&maintenance); err != nil || maintenance {
			return err
		}
		var priority int
		if err := tx.QueryRow("SELECT priority FROM devices WHERE id=?", p.ID).Scan(&priority); err != nil {
			return err
		}
		now := s.now()
		preferred, err := s.preferredDevices(tx, priority, now)
		if err != nil {
			return err
		}
		rows, err := tx.Query(`SELECT request FROM jobs WHERE status='QUEUED' AND created_at<=?
			AND json_extract(request,'$.type')='social.publish.video'
			AND json_extract(request,'$.params.botId')=? ORDER BY seq`,
			now.Add(-socialReserveDelay).UnixMilli(), s.config.SocialReserveBotID)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var raw []byte
			var job JobRequest
			if err = rows.Scan(&raw); err != nil {
				return err
			}
			if err = json.Unmarshal(raw, &job); err != nil {
				return err
			}
			if !preferredCanRun(preferred, job) {
				start = true
				break
			}
		}
		return rows.Err()
	})
	return start, err
}
