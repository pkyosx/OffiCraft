package shared

import "testing"

// The values are written out because each one is a wire fact between releases:
// comparing a constant with itself would let a changed value through.
func TestChannelNames(t *testing.T) {
	for _, tc := range []struct {
		name, got, want string
	}{
		{"ChannelServerName", ChannelServerName, "officraft-station"},
		{"ChannelOpaqueClientID", ChannelOpaqueClientID, "owner"},
		{"ChannelJoinLabel", ChannelJoinLabel, "officraft-join-v1"},
		{"ChannelJoinToStation", ChannelJoinToStation, "c2s"},
		{"ChannelJoinToBrowser", ChannelJoinToBrowser, "s2c"},
		{"ChannelPasskeyJoinLabel", ChannelPasskeyJoinLabel, "officraft-passkey-join-v1"},
		{"ChannelJoinALPN", ChannelJoinALPN, "officraft-join/1"},
	} {
		if tc.got != tc.want {
			t.Errorf("%s = %q, want %q", tc.name, tc.got, tc.want)
		}
	}
}
