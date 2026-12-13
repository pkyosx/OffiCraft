package main

import (
	"bytes"
	"io"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"
)

func TestStationClientsCarryTheLocalEntrySecret(t *testing.T) {
	t.Cleanup(func() { http.DefaultTransport = pristineDefaultTransport })
	getWith := func(client func() *http.Client) func(t *testing.T, base, secret string) {
		return func(t *testing.T, base, secret string) {
			t.Setenv(localSecretEnv, secret)
			resp, err := client().Get(base + "/api/self/secrets")
			if err != nil {
				t.Fatal(err)
			}
			resp.Body.Close()
		}
	}
	for _, tc := range []struct {
		name string
		send func(t *testing.T, base, secret string)
	}{
		{"download, upload and diff", getWith(newNoDeadlineClient)},
		{"the listen stream", getWith(newSSEStreamClient)},
		// realMain points the default transport, which every other client
		// uses, at the entry; secret list stands for them.
		{"a subcommand on the default client, from realMain", func(t *testing.T, base, secret string) {
			env := testEnv(map[string]string{"OC_BASE": base, "OC_TOKEN": "tok-1", localSecretEnv: secret})
			var out bytes.Buffer
			if rc := realMain([]string{"secret", "list"}, env, strings.NewReader(""), &out); rc != 0 {
				t.Fatalf("rc = %d, out %q; want 0", rc, out.String())
			}
			if want := "sec-000000000001  GitHub\n"; out.String() != want {
				t.Errorf("stdout = %q, want %q", out.String(), want)
			}
		}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var got []string
			entry := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				got = append(got, r.Method+" "+r.URL.Path+" secret="+r.Header.Get(localSecretHeader))
				_, _ = io.WriteString(w, `{"secrets":[{"id":"sec-000000000001","name":"GitHub","note":""}]}`)
			}))
			defer entry.Close()

			for _, secret := range []string{"s3", ""} {
				tc.send(t, entry.URL, secret)
			}
			want := []string{"GET /api/self/secrets secret=s3", "GET /api/self/secrets secret="}
			if !slices.Equal(got, want) {
				t.Errorf("the entry saw %q, want %q", got, want)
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
