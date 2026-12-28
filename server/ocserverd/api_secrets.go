package main

// 🔴 A stored secret's value travels in exactly two places: the owner's
// create/update request body and the AI's reveal response body. The owner never
// reads one back; the one value the owner is shown is a secret card's (see
// api_replycards_secret.go). A value must never reach a log
// line, an error message, an SSE frame, a chat row or telemetry — which is why
// every refusal names only fields and limits, and the one event here (a secret
// card's first retrieval) carries the card's id and status, never a value.

import (
	"crypto/cipher"
	"errors"
	"net/http"
	"regexp"
	"strconv"
	"unicode/utf8"
)

const (
	secretValueMaxChars   = 65536
	secretRevealMaxIDs    = 16
	secretRevealBodyBytes = 64 << 10
)

var (
	secretIDShape     = regexp.MustCompile(`^sec-[0-9a-f]{12}$`)
	secretCardIDShape = regexp.MustCompile(`^rc-[0-9a-f]{12}$`)
)

const secretOwnerRevealMsg = "secrets are revealed only to AI members through `ocagent secret`; " +
	"the owner manages them at /api/secrets"

const secretNotActiveAIMemberMsg = "only an active AI member may list or reveal secrets"

func validateSecretName(raw string) (string, string) {
	name := trimString(raw)
	if name == "" {
		return "", "name must not be blank"
	}
	if n := utf8.RuneCountInString(name); n > shortLabelMaxChars {
		return "", "name is " + strconv.Itoa(n) + " chars, over the " +
			strconv.Itoa(shortLabelMaxChars) + "-char limit"
	}
	return name, ""
}

func validateSecretNote(note string) string {
	if n := utf8.RuneCountInString(note); n > chatBodyMaxChars {
		return "note is " + strconv.Itoa(n) + " chars, over the " +
			strconv.Itoa(chatBodyMaxChars) + "-char limit"
	}
	return ""
}

// The refusal must not echo any part of the value, not even its length.
func validateSecretValue(value string) string {
	if value == "" {
		return "value must not be empty"
	}
	if utf8.RuneCountInString(value) > secretValueMaxChars {
		return "value is over the " + strconv.Itoa(secretValueMaxChars) + "-char limit"
	}
	return ""
}

func writeVaultError(w http.ResponseWriter, err error) {
	if errors.Is(err, errVaultUnconfigured) || errors.Is(err, errVaultKeyMissing) {
		writeError(w, http.StatusServiceUnavailable, err.Error())
		return
	}
	internalError(w, err)
}

// sealingCipher may mint the key only while no row exists to be orphaned.
func (s *apiServer) sealingCipher() (cipher.AEAD, error) {
	return s.vault.cipherFor(func() (bool, error) {
		n, err := s.dal.CountSealedValues()
		return n == 0, err
	})
}

func (s *apiServer) HandleListSecretsApiSecretsGet(w http.ResponseWriter, r *http.Request) {
	rows, err := s.dal.ListSecrets()
	if err != nil {
		internalError(w, err)
		return
	}
	out := secretsDTO{Secrets: []secretDTO{}}
	for _, sec := range rows {
		out.Secrets = append(out.Secrets, newSecretDTO(sec))
	}
	writeJSON(w, http.StatusOK, out)
}

func (s *apiServer) HandleCreateSecretApiSecretsPost(w http.ResponseWriter, r *http.Request) {
	var body SecretCreateDTO
	if !decodeJSONBodyRequired(w, r, &body, "name", "value") {
		return
	}
	name, problem := validateSecretName(body.Name)
	if problem == "" {
		problem = validateSecretValue(strOrEmpty(body.Value))
	}
	if problem == "" {
		problem = validateSecretNote(strOrEmpty(body.Note))
	}
	if problem != "" {
		writeError(w, http.StatusBadRequest, problem)
		return
	}
	aead, err := s.sealingCipher()
	if err != nil {
		writeVaultError(w, err)
		return
	}
	id := "sec-" + newHexID(12)
	nonce, ct, err := sealSecretValue(aead, id, *body.Value)
	if err != nil {
		internalError(w, err)
		return
	}
	now := nowSecs()
	sec := StoredSecret{
		ID: id, Name: name, Note: strOrEmpty(body.Note),
		Nonce: nonce, ValueCT: ct, KeyVersion: vaultKeyVersion,
		CreatedTS: now, UpdatedTS: now,
	}
	if err := s.dal.inTx(func(tx *writeTx) error { return insertSecretOn(tx, sec) }); err != nil {
		internalError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, newSecretDTO(sec))
}

func (s *apiServer) HandleUpdateSecretApiSecretsSecretIdPatch(w http.ResponseWriter, r *http.Request, secretId string) {
	var body SecretUpdateDTO
	if !decodeJSONBodyStrict(w, r, &body) {
		return
	}
	var name string
	if body.Name != nil {
		var problem string
		if name, problem = validateSecretName(*body.Name); problem != "" {
			writeError(w, http.StatusBadRequest, problem)
			return
		}
	}
	if body.Note != nil {
		if problem := validateSecretNote(*body.Note); problem != "" {
			writeError(w, http.StatusBadRequest, problem)
			return
		}
	}
	var aead cipher.AEAD
	if body.Value != nil {
		if problem := validateSecretValue(*body.Value); problem != "" {
			writeError(w, http.StatusBadRequest, problem)
			return
		}
		var err error
		if aead, err = s.sealingCipher(); err != nil {
			writeVaultError(w, err)
			return
		}
	}
	var updated StoredSecret
	err := s.dal.inTx(func(tx *writeTx) error {
		cur, err := getSecretOn(tx, secretId)
		if err != nil {
			return err
		}
		if cur == nil {
			return refuseInTx(http.StatusNotFound, "secret '"+secretId+"' not found")
		}
		if body.Name != nil {
			cur.Name = name
		}
		if body.Note != nil {
			cur.Note = *body.Note
		}
		if body.Value != nil {
			nonce, ct, err := sealSecretValue(aead, cur.ID, *body.Value)
			if err != nil {
				return err
			}
			cur.Nonce, cur.ValueCT, cur.KeyVersion = nonce, ct, vaultKeyVersion
		}
		cur.UpdatedTS = nowSecs()
		updated = *cur
		return updateSecretOn(tx, *cur)
	})
	if err != nil {
		writeTxError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, newSecretDTO(updated))
}

func (s *apiServer) HandleDeleteSecretApiSecretsSecretIdDelete(w http.ResponseWriter, r *http.Request, secretId string) {
	var deleted StoredSecret
	err := s.dal.inTx(func(tx *writeTx) error {
		cur, err := getSecretOn(tx, secretId)
		if err != nil {
			return err
		}
		if cur == nil {
			return refuseInTx(http.StatusNotFound, "secret '"+secretId+"' not found")
		}
		deleted = *cur
		return deleteSecretOn(tx, secretId)
	})
	if err != nil {
		writeTxError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, newSecretDTO(deleted))
}

// The route floor is agent, which the owner clears; the owner is refused here
// because values reach AI members only through `ocagent secret`.
func (s *apiServer) callerIsOwner(r *http.Request) bool {
	return s.principalOfRequest(r) == principalOwner
}

// resolvePrincipal falls back to agent when the roster read fails or finds no
// row, which is fail-open; the self secret routes ask the roster themselves and
// refuse anything but an active AI member.
func (s *apiServer) callerIsActiveAIMember(r *http.Request) bool {
	m, err := s.dal.GetMember(currentActor(r))
	if err != nil || m == nil || m.RosterStatus != RosterStatusActive {
		return false
	}
	class := classifyMember(m)
	return class == principalAgent || class == principalAdminAgent
}

func (s *apiServer) HandleListSelfSecretsApiSelfSecretsGet(w http.ResponseWriter, r *http.Request) {
	if s.callerIsOwner(r) {
		writeError(w, http.StatusForbidden, secretOwnerRevealMsg)
		return
	}
	if !s.callerIsActiveAIMember(r) {
		writeError(w, http.StatusForbidden, secretNotActiveAIMemberMsg)
		return
	}
	rows, err := s.dal.ListSecrets()
	if err != nil {
		internalError(w, err)
		return
	}
	out := selfSecretsDTO{Secrets: []selfSecretDTO{}}
	for _, sec := range rows {
		out.Secrets = append(out.Secrets, selfSecretDTO{ID: sec.ID, Name: sec.Name, Note: sec.Note})
	}
	writeJSON(w, http.StatusOK, out)
}

func (s *apiServer) HandleRevealSelfSecretsApiSelfSecretsRevealPost(w http.ResponseWriter, r *http.Request) {
	if s.callerIsOwner(r) {
		writeError(w, http.StatusForbidden, secretOwnerRevealMsg)
		return
	}
	if !s.callerIsActiveAIMember(r) {
		writeError(w, http.StatusForbidden, secretNotActiveAIMemberMsg)
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, secretRevealBodyBytes)
	var body SecretRevealRequestDTO
	if !decodeJSONBodyRequired(w, r, &body, "ids") {
		return
	}
	for _, id := range body.Ids {
		if !secretIDShape.MatchString(id) && !secretCardIDShape.MatchString(id) {
			writeError(w, http.StatusBadRequest, "ids must be secret ids (sec- followed by 12 lowercase hex digits) "+
				"or secret card ids (rc- followed by 12 lowercase hex digits)")
			return
		}
	}
	if problem := validateRevealIDs(body.Ids); problem != "" {
		writeError(w, http.StatusUnprocessableEntity, problem)
		return
	}
	// Both are read before the transaction: neither lock may be taken inside one.
	aead, keyErr := s.vault.cipherFor(nil)
	retention := s.secretCardRetention()
	actor := currentActor(r)
	now := nowSecs()
	var refused revealRefusals
	var stamped []ReplyCard
	out := secretRevealDTO{Secrets: make([]secretValueDTO, 0, len(body.Ids))}
	err := s.dal.inTx(func(tx *writeTx) error {
		found := make([]revealTarget, 0, len(body.Ids))
		for _, id := range body.Ids {
			target, err := resolveRevealTargetOn(tx, id, actor, now, &refused)
			if err != nil {
				return err
			}
			if target != nil {
				found = append(found, *target)
			}
		}
		if refused.any() {
			return nil
		}
		if keyErr != nil {
			return keyErr
		}
		for _, target := range found {
			if target.card != nil {
				value, err := openSecretValue(aead, target.card.ID, target.sealed.KeyVersion, target.sealed.Nonce, target.sealed.ValueCT)
				if err != nil {
					return err
				}
				if target.card.SecretRetrievedTS <= 0 {
					if err := stampSecretCardRetrievedOn(tx, target.card, now, retention); err != nil {
						return err
					}
					stamped = append(stamped, *target.card)
				}
				out.Secrets = append(out.Secrets, secretValueDTO{
					ID: target.card.ID, Name: target.card.Summary, Note: "", Value: value,
					ExpiresTS: positiveTS(target.card.SecretDestroyAfterTS),
				})
				continue
			}
			sec := target.secret
			value, err := openSecretValue(aead, sec.ID, sec.KeyVersion, sec.Nonce, sec.ValueCT)
			if err != nil {
				return err
			}
			out.Secrets = append(out.Secrets, secretValueDTO{ID: sec.ID, Name: sec.Name, Note: sec.Note, Value: value})
			if err := markSecretAccessedOn(tx, sec.ID, now); err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		writeVaultError(w, err)
		return
	}
	if refused.any() {
		refused.write(w)
		return
	}
	for _, c := range stamped {
		s.publishReplyCardToOwnerOnly(c, requestTrigger(r))
	}
	writeJSON(w, http.StatusOK, out)
}

func validateRevealIDs(ids []string) string {
	if len(ids) < 1 || len(ids) > secretRevealMaxIDs {
		return "ids must name 1–" + strconv.Itoa(secretRevealMaxIDs) + " secrets"
	}
	seen := make(map[string]bool, len(ids))
	for _, id := range ids {
		if seen[id] {
			return "ids must be unique: '" + id + "' appears more than once"
		}
		seen[id] = true
	}
	return ""
}
