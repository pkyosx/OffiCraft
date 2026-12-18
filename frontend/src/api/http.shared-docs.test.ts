import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { httpApi } from "./http";
import { ApiError } from "./errors";
import { AUTH_EXPIRED_EVENT, hasWritesInFlight } from "./client";

/** Stands in for XMLHttpRequest: records what was sent and answers when told. */
class FakeXHR {
  static last: FakeXHR;
  method = "";
  url = "";
  headers: Record<string, string> = {};
  body: unknown = null;
  status = 0;
  responseText = "";
  upload: { onprogress: ((e: { loaded: number }) => void) | null } = { onprogress: null };
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onabort: (() => void) | null = null;
  constructor() {
    FakeXHR.last = this;
  }
  open(method: string, url: string) {
    this.method = method;
    this.url = url;
  }
  setRequestHeader(name: string, value: string) {
    this.headers[name] = value;
  }
  send(body: unknown) {
    this.body = body;
  }
  answer(status: number, body: unknown) {
    this.status = status;
    this.responseText = JSON.stringify(body);
    this.onload?.();
  }
}

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
}

const fetchMock = vi.fn(async () => jsonResponse({}));

async function lastRequest() {
  const calls = fetchMock.mock.calls as unknown as [Request][];
  const req = calls[calls.length - 1]![0];
  const u = new URL(req.url);
  return {
    url: decodeURIComponent(u.pathname + u.search),
    method: req.method,
    contentType: req.headers.get("content-type"),
    body: await req.clone().text(),
  };
}

const WIRE_DOC = {
  id: "sd-0c41e97a2b58",
  kind: "link",
  attachment_id: "att-9e8d7c6b5a40",
  name: "API 規格",
  description: "",
  filename: "",
  mime: "text/uri-list",
  url: "https://example.com/spec",
  created_ts: 100,
  created_by: "mira",
  updated_ts: 200,
  updated_by: "owner",
  version_count: 2,
};

beforeEach(() => {
  fetchMock.mockReset();
  fetchMock.mockImplementation(async () => jsonResponse({}));
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("httpApi · shared docs", () => {
  describe("uploadAttachment", () => {
    beforeEach(() => {
      vi.stubGlobal("XMLHttpRequest", FakeXHR);
      FakeXHR.last = undefined as unknown as FakeXHR;
      localStorage.setItem("oc_token", "jwt-1");
    });
    afterEach(() => localStorage.clear());

    // The request opens only after the file has been read into memory.
    async function opened(): Promise<FakeXHR> {
      await vi.waitFor(() => expect(FakeXHR.last?.method).toBe("POST"));
      return FakeXHR.last;
    }

    it("a file that cannot be read fails the upload without sending anything", async () => {
      vi.spyOn(FileReader.prototype, "readAsArrayBuffer").mockImplementation(function (this: FileReader) {
        Object.defineProperty(this, "error", { value: new DOMException("The requested file could not be read", "NotReadableError") });
        queueMicrotask(() => this.onerror?.(new ProgressEvent("error") as ProgressEvent<FileReader>));
      });
      try {
        await expect(httpApi.uploadAttachment(new Blob(["x"]), "a.txt")).rejects.toMatchObject({ name: "NotReadableError" });
      } finally {
        vi.restoreAllMocks();
      }
      expect({ opened: FakeXHR.last?.method ?? "", writing: hasWritesInFlight() }).toEqual({ opened: "", writing: false });
    });

    it("posts the file's bytes read into memory, authorized, named by ?filename=, reports progress and answers the new id", async () => {
      const file = new Blob(["# hi"]);
      const sent: number[] = [];
      const done = httpApi.uploadAttachment(file, "錄影 1.mov", (n) => sent.push(n));
      expect(hasWritesInFlight()).toBe(true);
      const xhr = await opened();
      xhr.upload.onprogress!({ loaded: 2 });
      xhr.answer(200, { id: "att-000000000001", mime: "video/quicktime", filename: "錄影 1.mov" });

      expect(await done).toBe("att-000000000001");
      expect({
        method: xhr.method,
        url: xhr.url,
        headers: xhr.headers,
        body: xhr.body instanceof ArrayBuffer ? new TextDecoder().decode(xhr.body) : xhr.body,
      }).toEqual({
        method: "POST",
        url: "/api/chat/attachments?filename=%E9%8C%84%E5%BD%B1%201.mov",
        headers: { Authorization: "Bearer jwt-1", "Content-Type": "application/octet-stream" },
        body: "# hi",
      });
      expect(sent).toEqual([2]);
      expect(hasWritesInFlight()).toBe(false);
    });

    it("a refusal rejects with the server's error envelope as an ApiError", async () => {
      const done = httpApi.uploadAttachment(new Blob(["x"]), "a.txt");
      (await opened()).answer(400, {
        error: { code: "validation_error", message: "attachment exceeds the 100 MB size limit" },
      });
      const err = await done.catch((e: unknown) => e);
      expect(err).toBeInstanceOf(ApiError);
      expect({ ...(err as ApiError), message: (err as ApiError).message }).toEqual({
        name: "ApiError",
        message: "http 400 for POST /api/chat/attachments?filename=a.txt",
        status: 400,
        code: "validation_error",
        serverMessage: "attachment exceeds the 100 MB size limit",
        retryAfter: null,
      });
    });

    it("a 401 clears the token and signals the expired session before rejecting", async () => {
      const expired = vi.fn();
      window.addEventListener(AUTH_EXPIRED_EVENT, expired);
      const done = httpApi.uploadAttachment(new Blob(["x"]), "a.txt");
      (await opened()).answer(401, { error: { code: "unauthorized", message: "token expired" } });
      await expect(done).rejects.toMatchObject({ status: 401 });
      expect(localStorage.getItem("oc_token")).toBeNull();
      expect(expired).toHaveBeenCalledTimes(1);
      window.removeEventListener(AUTH_EXPIRED_EVENT, expired);
    });

    it("a 401 from a proxy in front of the station rejects, and the session stays signed in", async () => {
      const expired = vi.fn();
      window.addEventListener(AUTH_EXPIRED_EVENT, expired);
      const done = httpApi.uploadAttachment(new Blob(["x"]), "a.txt");
      (await opened()).answer(401, "Authorization Required");
      await expect(done).rejects.toMatchObject({ status: 401, code: "" });
      window.removeEventListener(AUTH_EXPIRED_EVENT, expired);
      expect({ expired: expired.mock.calls.length, token: localStorage.getItem("oc_token") }).toEqual({ expired: 0, token: "jwt-1" });
    });
  });

  it("listSharedDocs maps every field", async () => {
    fetchMock.mockImplementation(async () => jsonResponse({ docs: [WIRE_DOC] }));
    expect(await httpApi.listSharedDocs()).toEqual([
      {
        id: "sd-0c41e97a2b58",
        kind: "link",
        attachmentId: "att-9e8d7c6b5a40",
        name: "API 規格",
        description: "",
        filename: "",
        mime: "text/uri-list",
        url: "https://example.com/spec",
        createdTs: 100,
        createdBy: "mira",
        updatedTs: 200,
        updatedBy: "owner",
        versionCount: 2,
      },
    ]);
    expect((await lastRequest()).url).toBe("/api/shared-docs");
  });

  it("getSharedDoc carries the inline text and why it is omitted", async () => {
    fetchMock.mockImplementation(async () =>
      jsonResponse({ ...WIRE_DOC, text: null, text_omitted: "too_large" }),
    );
    const doc = await httpApi.getSharedDoc("sd-0c41e97a2b58");
    expect([doc.text, doc.textOmitted]).toEqual([null, "too_large"]);
  });

  it("createSharedDoc sends the content field its kind uses and answers the new id", async () => {
    fetchMock.mockImplementation(async () =>
      jsonResponse({ id: "sd-000000000002", updated_ts: 1, version_count: 1 }),
    );
    const id = await httpApi.createSharedDoc({
      kind: "link",
      name: "Board",
      description: "roadmap",
      url: "https://example.com/board",
    });
    expect(id).toBe("sd-000000000002");
    const req = await lastRequest();
    expect([req.method, req.url]).toEqual(["POST", "/api/shared-docs"]);
    expect(JSON.parse(req.body)).toEqual({
      kind: "link",
      name: "Board",
      description: "roadmap",
      attachment_id: null,
      url: "https://example.com/board",
    });
  });

  it("replaceSharedDoc sends null for every field it keeps, content included on a name-only edit", async () => {
    await httpApi.replaceSharedDoc("sd-1", { attachmentId: "att-000000000003" });
    const req = await lastRequest();
    expect([req.method, req.url]).toEqual(["POST", "/api/shared-docs/sd-1/replace"]);
    expect(JSON.parse(req.body)).toEqual({
      name: null,
      description: null,
      attachment_id: "att-000000000003",
      url: null,
    });
    await httpApi.replaceSharedDoc("sd-1", { name: "Renamed" });
    expect(JSON.parse((await lastRequest()).body)).toEqual({
      name: "Renamed",
      description: null,
      attachment_id: null,
      url: null,
    });
  });

  it("the version, restore and delete calls hit their routes", async () => {
    fetchMock.mockImplementation(async () =>
      jsonResponse({
        doc_id: "sd-1",
        versions: [
          {
            id: 7,
            kind: "file",
            attachment_id: "att-1",
            name: "Runbook",
            description: "",
            filename: "runbook.md",
            mime: "text/markdown",
            url: "/api/chat/attachment/att-1",
            created_ts: 5,
            created_by: "mira",
          },
        ],
      }),
    );
    expect((await httpApi.listSharedDocVersions("sd-1")).map((v) => [v.id, v.filename])).toEqual([
      [7, "runbook.md"],
    ]);
    const seen: string[] = [`${(await lastRequest()).method} ${(await lastRequest()).url}`];
    fetchMock.mockImplementation(async () => jsonResponse({}));
    for (const call of [
      () => httpApi.restoreSharedDocVersion("sd-1", 7),
      () => httpApi.deleteSharedDoc("sd-1"),
    ]) {
      await call();
      const req = await lastRequest();
      seen.push(`${req.method} ${req.url}`);
    }
    expect(seen).toEqual([
      "GET /api/shared-docs/sd-1/versions",
      "POST /api/shared-docs/sd-1/versions/7/restore",
      "DELETE /api/shared-docs/sd-1",
    ]);
  });
});
