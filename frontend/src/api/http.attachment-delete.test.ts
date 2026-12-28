import { afterEach, expect, it, vi } from "vitest";
import { httpApi } from "./http";
import { codeForStatus } from "./errorCodes";

afterEach(() => vi.unstubAllGlobals());

function stubFetch(body: unknown, status = 200) {
  const sent: { path: string; method: string; body: unknown }[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (req: Request) => {
      sent.push({ path: new URL(req.url).pathname, method: req.method, body: await req.json() });
      return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
    }),
  );
  return sent;
}

it("posts the ids to the uses, delete and restore routes", async () => {
  const sent = stubFetch({ attachments: [] });
  expect(await httpApi.listAttachmentUses(["att-1"])).toEqual([]);
  await httpApi.deleteAttachments(["att-1", "att-2"]);
  await httpApi.restoreAttachments(["att-2"]);
  expect(sent).toEqual([
    { path: "/api/attachments/uses", method: "POST", body: { ids: ["att-1"] } },
    { path: "/api/attachments/delete", method: "POST", body: { ids: ["att-1", "att-2"] } },
    { path: "/api/attachments/restore", method: "POST", body: { ids: ["att-2"] } },
  ]);
});

it("rejects with the server's reason", async () => {
  const message = "nothing was deleted: attachment 'att-1' not found";
  stubFetch({ error: { code: codeForStatus(404), message } }, 404);
  await expect(httpApi.deleteAttachments(["att-1"])).rejects.toMatchObject({ status: 404, serverMessage: message });
});
