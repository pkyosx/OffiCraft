package shared

// Names of the encrypted channel and its joins that the station
// (server/ocserverd), the warden (cli/ocwarden) and the browser
// (frontend/channelwasm) must spell alike. A warden can run a different release
// than its station, so a changed value is a wire change, not a rename.
const (
	// The station's name in the channel: TLS ServerName and certificate CN
	// (neither is checked: each client pins the station's key) and the OPAQUE
	// server identity of the password join.
	//
	// 🔴 The OPAQUE identities (this and ChannelOpaqueClientID) are sealed into
	// the station's OPAQUE key material file and the stored record, and
	// joinOpaqueConfID does not cover them: a changed value makes every
	// password join on an existing station fail as a wrong password, and
	// setting the password again does not fix it, because the key material
	// file keeps the old identity.
	ChannelServerName     = "officraft-station"
	ChannelOpaqueClientID = "owner"

	// The password join's transcript and key label and its OPAQUE context.
	ChannelJoinLabel = "officraft-join-v1"
	// Which way a password-join payload is sealed; part of the key label.
	ChannelJoinToStation = "c2s"
	ChannelJoinToBrowser = "s2c"

	ChannelPasskeyJoinLabel = "officraft-passkey-join-v1"

	// The only protocol a join connection offers; the station lets a key it
	// does not know through such a handshake and confines the connection to
	// the join routes.
	ChannelJoinALPN = "officraft-join/1"
)
