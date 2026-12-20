package main

import (
	"net/http"
	"os"
	"shared"
)

// A member spawned by a warden that has joined the encrypted channel talks to
// the warden's loopback entry, which refuses requests without this secret.
// Copy-twin of cli/ocwarden/channel.go's localSecretRT.
const (
	localSecretEnv    = "OC_LOCAL_SECRET"
	localSecretHeader = "X-OC-Local-Secret"
)

type localSecretRT struct {
	next   http.RoundTripper
	secret string
}

// Only loopback hosts get it: a secret for the local entry must never be sent
// to the station's public address.
func (t localSecretRT) RoundTrip(r *http.Request) (*http.Response, error) {
	if shared.IsLoopbackHost(r.URL.Host) {
		r = r.Clone(r.Context())
		r.Header.Set(localSecretHeader, t.secret)
	}
	return t.next.RoundTrip(r)
}

var pristineDefaultTransport = http.DefaultTransport

func withLocalSecret(next http.RoundTripper) http.RoundTripper {
	return withLocalSecretFromEnv(os.Getenv, next)
}

func withLocalSecretFromEnv(env func(string) string, next http.RoundTripper) http.RoundTripper {
	if s := env(localSecretEnv); s != "" {
		return localSecretRT{next: next, secret: s}
	}
	return next
}
