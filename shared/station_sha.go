package shared

// StationSHAHeader rides the server's SSE response and names the build the
// station runs. A reader that asks for a name nobody sent gets "", which is the
// same answer as an older station that sends no sha, so a rename is silent.
// Already-installed ocagents keep reading the old name until they update.
const StationSHAHeader = "X-Officraft-Station-Sha"
