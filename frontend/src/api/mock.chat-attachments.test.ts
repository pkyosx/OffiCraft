import { describe, it, expect, beforeEach } from "vitest";
import { mockApi, __resetMock } from "./mock";

describe("mock postChat attachments", () => {
  beforeEach(() => __resetMock());

  it("serves each uploaded attachment typed by its filename's extension", async () => {
    const png = new Blob(["png"], { type: "image/png" });
    const ids = [
      await mockApi.uploadAttachment(png, "shot.PNG"),
      await mockApi.uploadAttachment(png, "notes.txt"),
      await mockApi.uploadAttachment(new Blob(["hi"], { type: "text/plain" }), "report.pdf"),
      await mockApi.uploadAttachment(png, ""),
    ];
    await mockApi.postChat({
      to: "mira",
      body: "files",
      attachments: ids.map((id) => ({ id })),
    });
    const thread = await mockApi.listChat("mira");
    const sent = thread[thread.length - 1];
    expect(sent.attachments.map((a) => [a.id, a.filename, a.mime, a.isImage])).toEqual([
      [ids[0], "shot.PNG", "image/png", true],
      [ids[1], "notes.txt", "text/plain", false],
      [ids[2], "report.pdf", "application/pdf", false],
      [ids[3], "", "application/octet-stream", false],
    ]);
  });

  it("answers 400 for an attachment id nothing was uploaded under, and stores no message", async () => {
    const before = (await mockApi.listChat("mira")).length;
    await expect(
      mockApi.postChat({ to: "mira", body: "x", attachments: [{ id: "att-000000000000" }] }),
    ).rejects.toMatchObject({ status: 400, serverMessage: "attachment 'att-000000000000' not found" });
    expect((await mockApi.listChat("mira")).length).toBe(before);
  });
});
