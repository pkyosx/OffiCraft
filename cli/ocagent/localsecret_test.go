package main

import (
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestStationClientsCarryTheLocalEntrySecret(t *testing.T) {
	for _, tc := range []struct {
		name   string
		client func() *http.Client
	}{
		{"download, upload and diff", newNoDeadlineClient},
		{"the listen stream", newSSEStreamClient},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var got []string
			entry := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				got = append(got, r.Header.Get(localSecretHeader))
				w.WriteHeader(http.StatusNoContent)
			}))
			defer entry.Close()

			for _, secret := range []string{"s3", ""} {
				t.Setenv(localSecretEnv, secret)
				resp, err := tc.client().Get(entry.URL + "/api/events")
				if err != nil {
					t.Fatal(err)
				}
				resp.Body.Close()
			}
			if want := []string{"s3", ""}; len(got) != 2 || got[0] != want[0] || got[1] != want[1] {
				t.Errorf("the entry saw secrets %q, want %q", got, want)
			}
		})
	}
}

// The same hand-written cases sit in cli/ocwarden's copy of localSecretRT.
func TestLocalSecretRT(t *testing.T) {
	for _, tc := range []struct {
		url, want string
	}{
		{"http://127.0.0.1:7755/api/events", "s3"},
		{"http://localhost:7755/api/events", "s3"},
		{"http://LOCALHOST/api/events", "s3"},
		{"http://[::1]:7755/api/events", ""},
		{"https://station.example/api/events", ""},
		{"http://127.0.0.1.evil.example:7755/api/events", ""},
	} {
		var got string
		rt := localSecretRT{secret: "s3", next: roundTripFunc(func(r *http.Request) (*http.Response, error) {
			got = r.Header.Get(localSecretHeader)
			return &http.Response{StatusCode: http.StatusNoContent, Body: http.NoBody, Request: r}, nil
		})}
		req, _ := http.NewRequest("GET", tc.url, nil)
		if _, err := rt.RoundTrip(req); err != nil {
			t.Fatal(err)
		}
		if got != tc.want || req.Header.Get(localSecretHeader) != "" {
			t.Errorf("%s: sent secret %q (caller's request now %q), want %q and the caller's request untouched",
				tc.url, got, req.Header.Get(localSecretHeader), tc.want)
		}
	}
}

type roundTripFunc func(*http.Request) (*http.Response, error)

func (f roundTripFunc) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }
