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
	// A new listen transport notice must be added here, not as a literal in ocagent:
	// ocwarden's codex sidecar silently drops one it does not know.
	ListenNoticeHead   = "listen:"
	NoticeDisconnected = ListenNoticeHead + " disconnected"
	NoticeConnected    = ListenNoticeHead + " connected"
	NoticeGivingUp     = ListenNoticeHead + " giving up"
	// End-of-batch marker of the ack protocol; the listener prints the batch
	// token after one space.
	NoticeBatch = ListenNoticeHead + " batch"
	// Printed in place of both notices when the stream came back before the
	// held disconnect was due. Like the batch marker it is for the codex
	// sidecar only, never for the member: the sidecar re-reads its telemetry on
	// it, because a station restart loses that and nobody else asks again.
	NoticeResumed = ListenNoticeHead + " resumed"

	// The codex sidecar keeps chat apart from the rest, because only chat is
	// printed again after a nack, and never carries the four below into a later
	// session: each asks the session it was sent to to end.
	NoticeChat       = "chat from "
	NoticeOffboard   = "offboard: "
	NoticeRecycle    = "recycle: "
	NoticeSignal     = "signal "
	ContextHighTopic = "context-high"
	TokenExpiryTopic = "token-expiry"

	// "1" turns on the ack gate. Without it the listener falls back to "printed
	// means delivered" and marks read messages that never reached the model.
	// Set by whoever consumes stdout when printing proves nothing: the codex
	// sidecar, where each complete notice must become an App Server input, and
	// the claude notification mod, where each payload is a prompt submit; both
	// can be refused. Only the parent knows — never infer it from a tty, the
	// parent process or the member id: a wrong guess (ack mode with nobody
	// answering) hangs the drain.
	ListenAckEnv = "OC_LISTEN_ACK"
	// Moves the answers from stdin to a file: a mod's child gets its stdin once,
	// at spawn. The mod overwrites the whole file with `ack N` or `nack N`.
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
