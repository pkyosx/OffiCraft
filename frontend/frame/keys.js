// The public halves of the keys that sign a station's console: the main one and
// the spare. JWK, ECDSA P-256. Empty until the real keys exist: nothing opens,
// and bin/publish-console-shell refuses to publish it.
self.OC_FRAME_KEYS = [];
