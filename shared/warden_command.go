package shared

// Verbs of the warden-command frame the server sends and ocwarden parses. An
// older warden refuses a verb it does not know as unknown-rpc (logged, skipped),
// so changing a value here silently strands every warden not yet updated.
const (
	WardenVerbStart     = "start"
	WardenVerbStop      = "stop"
	WardenVerbUninstall = "uninstall"
	WardenVerbUpdate    = "update"
	// renew CARRIES NO CREDENTIAL (owner ruling rc-0572eaeb0f4d, option A): the
	// station only says GO; ocwarden's existing renewal path does the rest. Not
	// redundant with credential exp: a credential signed by a retired key is
	// worthless at any age, and no clock can see that.
	WardenVerbRenew = "renew"
	// Legacy alias ocwarden still accepts; the server still counts its
	// receipts as a stop. worker_start is retired outright: a spawn can wait
	// for the fleet to converge, a kill must not.
	WardenVerbWorkerStop = "worker_stop"
)

// A stop receipt whose reason starts with this was a no-op: that warden held no
// session. The server keys off the prefix only, so ocwarden may append detail.
const StopNoopReasonPrefix = "no_such_session"
