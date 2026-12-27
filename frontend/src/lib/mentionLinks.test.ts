import { describe, it, expect } from "vitest";
import {
  findMentions,
  linkMentions,
  mentionHref,
  mentionTargetFromHref,
  splitMentions,
  unlinkMentions,
  type NamedMentionTarget,
} from "./mentionLinks";

const EVA: NamedMentionTarget = { kind: "member", id: "m-eva", name: "Family Money Eva" };
const FAMILY: NamedMentionTarget = { kind: "member", id: "m-fam", name: "Family" };
const O7: NamedMentionTarget = { kind: "worker", id: "ow-o7", name: "外包 · O-7" };
const ALL = [FAMILY, EVA, O7];

describe("linkMentions", () => {
  it("staff and outsource mentions → markdown links to their detail routes", () => {
    expect(linkMentions("@Family Money Eva 請和 @外包 · O-7 對一下", ALL)).toBe(
      "[@Family Money Eva](/#office/member/m-eva) 請和 [@外包 · O-7](/#office/worker/ow-o7) 對一下",
    );
  });

  it("a name that is a prefix of a longer name → the longest name wins", () => {
    expect(linkMentions("@Family Money Eva hi, @Family too", ALL)).toBe(
      "[@Family Money Eva](/#office/member/m-eva) hi, [@Family](/#office/member/m-fam) too",
    );
  });

  it("an @ glued to a preceding word (email) → left alone", () => {
    expect(linkMentions("mail me at x@Family.com", ALL)).toBe("mail me at x@Family.com");
  });

  it("a name followed by more latin letters → not a mention of the shorter name", () => {
    expect(linkMentions("@Familyish", ALL)).toBe("@Familyish");
  });

  it("outsource names of one task → each links to its own member, and a -<n> not on the roster links to nobody", () => {
    const first: NamedMentionTarget = { kind: "worker", id: "ow-1", name: "T-1002" };
    const second: NamedMentionTarget = { kind: "worker", id: "ow-2", name: "T-1002-2" };
    expect(linkMentions("@T-1002 @T-1002-2 @T-1002-23", [first, second])).toBe(
      "[@T-1002](/#office/worker/ow-1) [@T-1002-2](/#office/worker/ow-2) @T-1002-23",
    );
    expect(linkMentions("@T-1002-2 請看 @T-1002 - 2 與 @T-1002-做完", [first])).toBe(
      "@T-1002-2 請看 [@T-1002](/#office/worker/ow-1) - 2 與 [@T-1002](/#office/worker/ow-1)-做完",
    );
  });

  it("-<n> after a staff member's name → still a mention of that member", () => {
    const eva: NamedMentionTarget = { kind: "member", id: "m-eva", name: "Eva" };
    expect(linkMentions("@Eva-2 點開會", [eva])).toBe("[@Eva](/#office/member/m-eva)-2 點開會");
  });

  it("CJK text running straight after a name → still a mention", () => {
    const xm: NamedMentionTarget = { kind: "member", id: "m-xm", name: "小明" };
    expect(linkMentions("@小明你好", [xm])).toBe("[@小明](/#office/member/m-xm)你好");
  });

  it("mentions inside inline code, a fenced block or an existing link → untouched", () => {
    const text = [
      "`ping @Family` and @Family",
      "```",
      "@Family",
      "```",
      "[see @Family](https://example.com) @Family",
    ].join("\n");
    expect(linkMentions(text, ALL)).toBe(
      [
        "`ping @Family` and [@Family](/#office/member/m-fam)",
        "```",
        "@Family",
        "```",
        "[see @Family](https://example.com) [@Family](/#office/member/m-fam)",
      ].join("\n"),
    );
  });

  it("a name containing brackets → brackets escaped in the link label", () => {
    const odd: NamedMentionTarget = { kind: "member", id: "m-odd", name: "A[1]" };
    expect(linkMentions("@A[1] ok", [odd])).toBe("[@A\\[1\\]](/#office/member/m-odd) ok");
  });

  it("an unknown @name → text unchanged, while a known one on the same line is linked", () => {
    expect(linkMentions("@Nobody and @Family", ALL)).toBe(
      "@Nobody and [@Family](/#office/member/m-fam)",
    );
  });
});

describe("findMentions", () => {
  it("mentions across lines → offsets into the whole text, skipping fences, code spans and links", () => {
    const text = "@Family hi\n```\n@Family\n```\n`@Family` [@Family](/x) @外包 · O-7";
    expect(findMentions(text, ALL)).toEqual([
      { start: 0, end: 7, target: FAMILY },
      { start: 51, end: 60, target: O7 },
    ]);
  });
});

describe("mentionTargetFromHref", () => {
  it("member and worker routes → their target; any other path → null", () => {
    expect(mentionTargetFromHref("/#office/member/m-eva")).toEqual({ kind: "member", id: "m-eva" });
    expect(mentionTargetFromHref("/#office/worker/ow-o7")).toEqual({ kind: "worker", id: "ow-o7" });
    expect(mentionTargetFromHref("/#office/member/m-eva/from/replies")).toBeNull();
    expect(mentionTargetFromHref("/#tasks/T-1")).toBeNull();
  });

  it("what mentionHref writes → parses back to the same target, id encoding included", () => {
    expect(mentionHref({ kind: "worker", id: "ow-o7" })).toBe("/#office/worker/ow-o7");
    expect(mentionTargetFromHref(mentionHref({ kind: "worker", id: "ow-o7" }))).toEqual({
      kind: "worker",
      id: "ow-o7",
    });
    expect(mentionHref({ kind: "member", id: "a b/c" })).toBe("/#office/member/a%20b%2Fc");
    expect(mentionTargetFromHref(mentionHref({ kind: "member", id: "a b/c" }))).toEqual({
      kind: "member",
      id: "a b/c",
    });
  });
});

describe("unlinkMentions", () => {
  it("what linkMentions wrote → the @name text it was written from", () => {
    const typed = "@Family Money Eva 請和 @外包 · O-7 對一下 @A[1]";
    const odd: NamedMentionTarget = { kind: "member", id: "m-odd", name: "A[1]" };
    expect(unlinkMentions(linkMentions(typed, [...ALL, odd]))).toBe(typed);
  });

  it("links to other destinations → left as written", () => {
    expect(unlinkMentions("[@doc](https://example.com) [@x](/#tasks/T-1) [see](/#office/member/m-1)")).toBe(
      "[@doc](https://example.com) [@x](/#tasks/T-1) [see](/#office/member/m-1)",
    );
  });

  it("a quote cut by the server anywhere inside a mention link → @name and the ellipsis", () => {
    expect(unlinkMentions("看一下 [@Mira](/#office/member/m-1) 和 [@Family](/#office/mem…")).toBe(
      "看一下 @Mira 和 @Family…",
    );
    expect(unlinkMentions("和 [@Mira](/#off…")).toBe("和 @Mira…");
    expect(unlinkMentions("和 [@Mira](…")).toBe("和 @Mira…");
    expect(unlinkMentions("和 [@Mira]…")).toBe("和 @Mira…");
    expect(unlinkMentions("和 [@Fam…")).toBe("和 @Fam…");
  });

  it("a quote cut inside a link to another destination → left as written", () => {
    expect(unlinkMentions("見 [@doc](https://exa…")).toBe("見 [@doc](https://exa…");
  });
});

describe("splitMentions", () => {
  it("text with mention links → plain runs and targets with the written @label; other links stay text", () => {
    expect(
      splitMentions("請 [@A\\[1\\]](/#office/member/m-a) 看 [doc](/docs/x) 和 [@外包 · O-7](/#office/worker/ow-7)"),
    ).toEqual([
      "請 ",
      { kind: "member", id: "m-a", label: "@A[1]" },
      " 看 [doc](/docs/x) 和 ",
      { kind: "worker", id: "ow-7", label: "@外包 · O-7" },
    ]);
  });

  it("text without a mention link → one plain run", () => {
    expect(splitMentions("@Mira 在嗎")).toEqual(["@Mira 在嗎"]);
  });
});
