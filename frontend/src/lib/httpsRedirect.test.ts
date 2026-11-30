import { describe, expect, it } from "vitest";
import { httpsRedirectTarget, isLoopbackHost } from "./httpsRedirect";

describe("isLoopbackHost", () => {
  it.each([
    { host: "localhost", want: true },
    { host: "LocalHost", want: true },
    { host: "127.0.0.1", want: true },
    { host: "127.0.0.1:7755", want: true },
    { host: "LOCALHOST:80", want: true },
    { host: "127.0.0.1:", want: true },
    { host: "::1", want: false },
    { host: "[::1]:7755", want: false },
    { host: "127.0.0.53", want: false },
    { host: "127.0.0.2:7755", want: false },
    { host: "localhost.evil.com", want: false },
    { host: "station.example.com", want: false },
    { host: "", want: false },
    { host: " localhost ", want: false },
  ])("host $host is loopback: $want", ({ host, want }) => {
    expect(isLoopbackHost(host)).toBe(want);
  });
});

describe("httpsRedirectTarget", () => {
  it.each([
    {
      name: "a remote http page moves to https with path, query and hash intact",
      url: "http://officraft-x.hardcoretech.link/?login=abc#tasks/T-1",
      want: "https://officraft-x.hardcoretech.link/?login=abc#tasks/T-1",
    },
    {
      name: "a remote http deep path keeps its port and every part",
      url: "http://station.example.com:8443/diff?before=a&after=b#x",
      want: "https://station.example.com:8443/diff?before=a&after=b#x",
    },
    {
      name: "a remote https page stays",
      url: "https://officraft-x.hardcoretech.link/?login=abc#tasks/T-1",
      want: null,
    },
    { name: "a local 127.0.0.1 http page stays", url: "http://127.0.0.1:7755/?code=xyz", want: null },
    { name: "a local localhost http page stays", url: "http://localhost/", want: null },
    { name: "an IPv6 loopback http page moves to https", url: "http://[::1]:7755/", want: "https://[::1]:7755/" },
  ])("$name", ({ url, want }) => {
    expect(httpsRedirectTarget(new URL(url))).toBe(want);
  });
});
