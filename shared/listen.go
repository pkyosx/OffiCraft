package shared

// What ocagent's listener prints and what reads it: the Codex sidecar and the
// claude notification mod in ocwarden match these at column 0 with HasPrefix.
// A member machine can run an ocwarden and an ocagent from different releases,
// so a changed value is a wire change, not a rename.
const (
	AgentLinePrefix = "[ocagent] "

	// Every transport notice starts with this head; the sidecar drops any
	// "[ocagent] listen:" line it does not recognise, so a notice that loses
	// the head becomes a turn on the model.
	ListenNoticeHead   = "listen:"
	NoticeDisconnected = ListenNoticeHead + " disconnected"
	NoticeConnected    = ListenNoticeHead + " connected"
	NoticeGivingUp     = ListenNoticeHead + " giving up"
	// End-of-batch marker of the ack protocol; the listener prints the batch
	// token after one space.
	NoticeBatch = ListenNoticeHead + " batch"

	// "1" turns on the ack gate. Without it the listener falls back to "printed
	// means delivered" and marks read messages that never reached the model.
	ListenAckEnv     = "OC_LISTEN_ACK"
	ListenAckFileEnv = "OC_LISTEN_ACK_FILE"
	ListenCodexFlag  = "deliver-codex"
)

// The environment ocwarden exports into a member's launch line and ocagent
// reads.
const (
	BaseEnv       = "OC_BASE"
	IDEnv         = "OC_ID"
	TokenEnv      = "OC_TOKEN"
	SessionEnv    = "OC_SESSION"
	TmuxSocketEnv = "OC_TMUX_SOCKET"
	AgentHomeEnv  = "OC_AGENT_HOME"
)
