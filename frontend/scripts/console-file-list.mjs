// The list of a console's files as one line of text: "<sha256>=<path>" for each,
// separated by single spaces. It is all the signer gets to see of a console, so
// that no file or archive from where npm ran comes near the private key.

const MAX_FILES = 300;
const MAX_PATH = 200;
// No name starts with a dot, so neither "." nor ".." is one.
const ENTRY = /^([0-9a-f]{64})=((?:\/[A-Za-z0-9_-][A-Za-z0-9._-]*)+)$/;

export function formatFileList(files) {
  const text = Object.entries(files).map(([path, sha]) => `${sha}=${path}`).join(" ");
  parseFileList(text);
  return text;
}

/**
 * The files of a list nobody vouches for. No message repeats a part of it:
 * GitHub Actions takes some texts in a job's output for commands.
 */
export function parseFileList(text) {
  const entries = text.split(" ");
  if (entries.length > MAX_FILES) throw new Error(`the list has ${entries.length} entries; at most ${MAX_FILES} are allowed`);
  const files = new Map();
  for (const [i, entry] of entries.entries()) {
    const [, sha, path] = ENTRY.exec(entry) ?? [];
    if (!path) throw new Error(`entry ${i + 1} of the list is not <sha256>=/<path> with plain letters, digits, ".", "_" and "-"`);
    if (path.length > MAX_PATH) throw new Error(`the path of entry ${i + 1} of the list is longer than ${MAX_PATH} characters`);
    if (files.has(path)) throw new Error(`entry ${i + 1} of the list repeats a path`);
    files.set(path, sha);
  }
  return Object.fromEntries(files);
}
