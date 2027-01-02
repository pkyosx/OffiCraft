package main

import (
	"reflect"
	"testing"

	"github.com/pressly/goose/v3"
)

func TestMigration00144(t *testing.T) {
	db := openMigratedTo(t, 143)
	if _, err := db.Exec(`INSERT INTO push_subscription (endpoint, p256dh, auth, expiration_time, created_ts, updated_ts)
		VALUES ('https://push.example/one', 'vine', 'moss', NULL, 10, 20)`); err != nil {
		t.Fatalf("seed at 143: %v", err)
	}

	if err := goose.UpTo(db, "migrations", 144); err != nil {
		t.Fatalf("goose up to 144: %v", err)
	}
	got, err := NewDAL(db).ListPushSubscriptions()
	if err != nil {
		t.Fatalf("ListPushSubscriptions: %v", err)
	}
	want := []PushSubscription{{
		Endpoint: "https://push.example/one", P256dh: "vine", Auth: "moss",
		NotifyReplyCards: true, NotifyMessages: false,
	}}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("a browser subscribed before the upgrade = %#v, want %#v", got, want)
	}

	if err := goose.DownTo(db, "migrations", 143); err != nil {
		t.Fatalf("goose down to 143: %v", err)
	}
	var endpoint, p256dh, auth string
	if err := db.QueryRow(`SELECT endpoint, p256dh, auth FROM push_subscription`).Scan(&endpoint, &p256dh, &auth); err != nil {
		t.Fatalf("read after down: %v", err)
	}
	if endpoint != "https://push.example/one" || p256dh != "vine" || auth != "moss" {
		t.Fatalf("the subscription after down = %q %q %q", endpoint, p256dh, auth)
	}
}
