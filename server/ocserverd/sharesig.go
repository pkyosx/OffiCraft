package main

// Share links: an HMAC over exactly what they grant, with no expiry, no
// per-link revocation and no stored state (owner-approved minimal design). An
// external reply card's link is signed the same way, but its card is also looked
// up on every request, so that one can be ended.
// The links an AI tool gets expire: api_mcp_file.go.
//
// KEY: domain-separated from the signing key (SHA-256 over a versioned label +
// the key), NEVER the JWT key used raw — a share sig must not be convertible
// into JWT-signed material.

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"net/url"
)

const shareSigLen = 32

func deriveLinkKey(label string, secret []byte) []byte {
	sum := sha256.Sum256(append([]byte(label), secret...))
	return sum[:]
}

func deriveShareKey(secret []byte) []byte { return deriveLinkKey("officraft.share.hmac.v1:", secret) }

func shareSigFor(secret []byte, attachmentID string) string {
	mac := hmac.New(sha256.New, deriveShareKey(secret))
	mac.Write([]byte(attachmentID))
	return base64.RawURLEncoding.EncodeToString(mac.Sum(nil))[:shareSigLen]
}

func verifyShareSig(secret []byte, attachmentID, sig string) bool {
	return hmac.Equal([]byte(shareSigFor(secret, attachmentID)), []byte(sig))
}

// The comparison sig covers both addresses AND both column labels; leaving the
// labels out would let a recipient relabel a column under a valid sig. Its
// label differs from the attachment label so neither sig replays as the other.
func deriveDiffKey(secret []byte) []byte { return deriveLinkKey("officraft.diff.hmac.v1:", secret) }

func diffSigPayload(before, after, labelBefore, labelAfter string) string {
	return url.Values{
		"after":        {after},
		"before":       {before},
		"label_after":  {labelAfter},
		"label_before": {labelBefore},
	}.Encode()
}

func diffSigFor(secret []byte, before, after, labelBefore, labelAfter string) string {
	mac := hmac.New(sha256.New, deriveDiffKey(secret))
	mac.Write([]byte(diffSigPayload(before, after, labelBefore, labelAfter)))
	return base64.RawURLEncoding.EncodeToString(mac.Sum(nil))[:shareSigLen]
}

func verifyDiffSig(secret []byte, before, after, labelBefore, labelAfter, sig string) bool {
	return hmac.Equal([]byte(diffSigFor(secret, before, after, labelBefore, labelAfter)), []byte(sig))
}

// Its own label keeps a card's sig from opening a file or a comparison, and
// theirs from opening a card.
func deriveExternalCardKey(secret []byte) []byte {
	sum := sha256.Sum256(append([]byte("officraft.external-card.hmac.v1:"), secret...))
	return sum[:]
}

func externalCardSigFor(secret []byte, cardID string) string {
	mac := hmac.New(sha256.New, deriveExternalCardKey(secret))
	mac.Write([]byte(cardID))
	return base64.RawURLEncoding.EncodeToString(mac.Sum(nil))[:shareSigLen]
}

func verifyExternalCardSig(secret []byte, cardID, sig string) bool {
	return hmac.Equal([]byte(externalCardSigFor(secret, cardID)), []byte(sig))
}

// 🔴 Every sig kind lives exactly as long as the ring key that signed them:
// removing a key kills every link made under it at once, with no grace period —
// intentionally, since a key removed as possibly leaked must not keep its
// reading authority alive through any kind of link. The one exception is
// turning on channel enforce mode: the keys it drops stay valid for share links
// (keyring.shareOnly), because share links must survive that switch.
func shareSigForRing(kr *keyring, attachmentID string) string {
	secret := kr.signingSecret()
	if len(secret) == 0 {
		return ""
	}
	return shareSigFor(secret, attachmentID)
}

// No early exit: the time taken must not say WHICH key matched, or whether an
// early key matched at all.
func verifiesUnderAnyShareKey(kr *keyring, verify func(secret []byte) bool) bool {
	ok := false
	for _, secret := range kr.shareVerifySecrets() {
		if verify(secret) {
			ok = true
		}
	}
	return ok
}

func verifyShareSigAnyKey(kr *keyring, attachmentID, sig string) bool {
	return verifiesUnderAnyShareKey(kr, func(secret []byte) bool { return verifyShareSig(secret, attachmentID, sig) })
}

func diffSigForRing(kr *keyring, before, after, labelBefore, labelAfter string) string {
	secret := kr.signingSecret()
	if len(secret) == 0 {
		return ""
	}
	return diffSigFor(secret, before, after, labelBefore, labelAfter)
}

func verifyDiffSigAnyKey(kr *keyring, before, after, labelBefore, labelAfter, sig string) bool {
	return verifiesUnderAnyShareKey(kr, func(secret []byte) bool {
		return verifyDiffSig(secret, before, after, labelBefore, labelAfter, sig)
	})
}

func externalCardSigForRing(kr *keyring, cardID string) string {
	secret := kr.signingSecret()
	if len(secret) == 0 {
		return ""
	}
	return externalCardSigFor(secret, cardID)
}

func verifyExternalCardSigAnyKey(kr *keyring, cardID, sig string) bool {
	return verifiesUnderAnyShareKey(kr, func(secret []byte) bool { return verifyExternalCardSig(secret, cardID, sig) })
}
