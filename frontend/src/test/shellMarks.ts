// Import first: the page of a console opened from a static host, as its worker
// marks it (public/sw.js). consoleShell/mode.ts reads the marks once.
export const SHELL_STATION = "https://office.example.com";
for (const [name, content] of [["oc-console-shell", "/repo/"], ["oc-console-station", SHELL_STATION]]) {
  const mark = document.createElement("meta");
  mark.name = name;
  mark.content = content;
  document.head.append(mark);
}
