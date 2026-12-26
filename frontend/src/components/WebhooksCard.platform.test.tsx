// WebhooksCard · webhook 平台驗證區塊.
//
// Locked here:
//   1. The create form carries a platform dropdown (generic/slack/github,
//      default generic). Choosing slack/github reveals a REQUIRED Signing
//      Secret field + a platform helper; generic hides it entirely.
//   2. Create sends platform + signingSecret through the api client.
//   3. A row NEVER shows the secret value; the row head slot holds the compact
//      事件統計 summary.
//
// Uses a small stateful in-memory api mock (create → refetch roundtrip). The
// mock stores the secret out-of-band and only echoes has_signing_secret, so a
// leaked plaintext would be observable in the DOM — the test asserts it isn't.

import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, fireEvent, waitFor, within } from "@testing-library/react";
import { I18nProvider } from "../i18n";
import { zh } from "../i18n/locales/zh";
import { WebhooksCard } from "./WebhooksCard";
import type {
  WebhookEndpoint,
  WebhookCreateInput,
  WebhookUpdate,
} from "../api/adapter";

// ── stateful webhook store (mirrors the server: secret is write-only) ──
let store: WebhookEndpoint[] = [];
const secretVault = new Map<string, string>();
const createWebhook = vi.fn(
  async (_memberId: string, input: WebhookCreateInput) => {
    const platform = input.platform ?? "generic";
    const secret = input.signingSecret?.trim() ?? "";
    const hasSecret = platform !== "generic" && secret !== "";
    if (hasSecret) secretVault.set(input.endpointId, secret);
    const created: WebhookEndpoint = {
      endpointId: input.endpointId,
      purpose: input.purpose ?? "",
      status: "enabled",
      createdTs: 0,
      token: "mock-token-000000000000",
      platform,
      hasSigningSecret: hasSecret,
      lastReceivedTs: 0,
      deliveredCount: 0,
      droppedCount: 0,
      lastDropReason: "",
      connections: [],
    };
    store = [...store, created];
    return { ...created }; // never echo the secret
  }
);
const updateWebhook = vi.fn(
  async (_memberId: string, endpointId: string, patch: WebhookUpdate) => {
    const e = store.find((x) => x.endpointId === endpointId)!;
    if (patch.status !== undefined) e.status = patch.status;
    if (patch.purpose !== undefined) e.purpose = patch.purpose;
    if (patch.signingSecret !== undefined) {
      const s = patch.signingSecret.trim();
      if (s) {
        secretVault.set(endpointId, s);
        e.hasSigningSecret = true;
      }
    }
    return { ...e };
  }
);

const disconnectMcpTool = vi.fn(
  async (_memberId: string, endpointId: string, id: string) => {
    const e = store.find((x) => x.endpointId === endpointId)!;
    e.connections = e.connections.filter((c) => c.id !== id);
  }
);

vi.mock("../api", () => ({
  api: {
    listWebhooks: () => Promise.resolve(store.map((e) => ({ ...e }))),
    createWebhook: (memberId: string, input: WebhookCreateInput) =>
      createWebhook(memberId, input),
    updateWebhook: (memberId: string, endpointId: string, patch: WebhookUpdate) =>
      updateWebhook(memberId, endpointId, patch),
    deleteWebhook: () => Promise.resolve(),
    disconnectMcpTool: (memberId: string, endpointId: string, id: string) =>
      disconnectMcpTool(memberId, endpointId, id),
  },
}));

function renderCard() {
  return render(
    <I18nProvider>
      <WebhooksCard memberId="mira" />
    </I18nProvider>
  );
}

beforeEach(() => {
  store = [];
  secretVault.clear();
  createWebhook.mockClear();
  updateWebhook.mockClear();
  disconnectMcpTool.mockClear();
});

const w = zh.mp.webhook;

describe("WebhooksCard · webhook platform + signing secret", () => {
  it("shows the required secret field for slack; hides it for generic", async () => {
    const utils = renderCard();
    fireEvent.click(utils.getByTestId("mp-webhook-toggle"));
    fireEvent.click(await utils.findByTestId("mp-webhook-add"));

    // Every form row is label-first.
    expect(utils.getByText(w.endpointIdLabel)).toBeTruthy();
    expect(utils.getByText(w.purposeLabel)).toBeTruthy();
    expect(utils.getByText(w.platformLabel)).toBeTruthy();

    // Default generic → no secret field.
    expect(utils.queryByTestId("mp-webhook-secret-input")).toBeNull();

    // Choose slack → the secret field + required hint appear.
    fireEvent.change(utils.getByTestId("mp-webhook-platform-select"), {
      target: { value: "slack" },
    });
    const secret = utils.getByTestId("mp-webhook-secret-input");
    expect(secret).toBeTruthy();
    expect(secret.getAttribute("aria-required")).toBe("true");
    expect(utils.getByText(w.signingSecretLabel)).toBeTruthy();
    expect(utils.getByText(w.helperSlack)).toBeTruthy();

    // Create stays disabled (endpoint id + secret both still blank).
    const createBtn = utils.getByTestId("mp-webhook-create") as HTMLButtonElement;
    expect(createBtn.disabled).toBe(true);

    // Back to generic → the secret field disappears.
    fireEvent.change(utils.getByTestId("mp-webhook-platform-select"), {
      target: { value: "generic" },
    });
    expect(utils.queryByTestId("mp-webhook-secret-input")).toBeNull();
  });

  it("keeps create disabled for slack until endpoint id AND secret are set", async () => {
    const utils = renderCard();
    fireEvent.click(utils.getByTestId("mp-webhook-toggle"));
    fireEvent.click(await utils.findByTestId("mp-webhook-add"));
    fireEvent.change(utils.getByTestId("mp-webhook-platform-select"), {
      target: { value: "slack" },
    });
    const createBtn = utils.getByTestId("mp-webhook-create") as HTMLButtonElement;

    // endpoint id only → still disabled (missing secret)
    fireEvent.change(
      utils.getByPlaceholderText(w.endpointIdPlaceholder),
      { target: { value: "slack-in" } }
    );
    expect(createBtn.disabled).toBe(true);

    // add the secret → enabled
    fireEvent.change(utils.getByTestId("mp-webhook-secret-input"), {
      target: { value: "shhh-signing-secret" },
    });
    expect(createBtn.disabled).toBe(false);
  });

  it("creates a slack endpoint with platform + secret, then renders the row without leaking the secret", async () => {
    const utils = renderCard();
    fireEvent.click(utils.getByTestId("mp-webhook-toggle"));
    fireEvent.click(await utils.findByTestId("mp-webhook-add"));
    fireEvent.change(utils.getByTestId("mp-webhook-platform-select"), {
      target: { value: "slack" },
    });
    fireEvent.change(utils.getByPlaceholderText(w.endpointIdPlaceholder), {
      target: { value: "slack-in" },
    });
    fireEvent.change(utils.getByTestId("mp-webhook-secret-input"), {
      target: { value: "shhh-signing-secret" },
    });
    fireEvent.click(utils.getByTestId("mp-webhook-create"));

    await waitFor(() =>
      expect(createWebhook).toHaveBeenCalledWith("mira", {
        endpointId: "slack-in",
        purpose: "",
        platform: "slack",
        signingSecret: "shhh-signing-secret",
      })
    );

    await utils.findByTestId("mp-webhook-stats-slack-in");

    // The secret plaintext is NEVER in the DOM.
    expect(utils.container.textContent).not.toContain("shhh-signing-secret");
  });

  it("creates a generic endpoint with no secret and no rotate-secret entry", async () => {
    const utils = renderCard();
    fireEvent.click(utils.getByTestId("mp-webhook-toggle"));
    fireEvent.click(await utils.findByTestId("mp-webhook-add"));
    fireEvent.change(utils.getByPlaceholderText(w.endpointIdPlaceholder), {
      target: { value: "generic-in" },
    });
    fireEvent.click(utils.getByTestId("mp-webhook-create"));

    await waitFor(() =>
      expect(createWebhook).toHaveBeenCalledWith("mira", {
        endpointId: "generic-in",
        purpose: "",
        platform: "generic",
      })
    );
    await utils.findByTestId("mp-webhook-stats-generic-in");
    // generic rows never expose the rotate-secret entry
    expect(utils.queryByTestId("mp-webhook-rotate-generic-in")).toBeNull();
  });

  it("rotates the signing secret through updateWebhook (write-only, never echoed)", async () => {
    store = [
      {
        endpointId: "gh-in",
        purpose: "",
        status: "enabled",
        createdTs: 0,
        token: "mock-token-111111111111",
        platform: "github",
        hasSigningSecret: true,
        lastReceivedTs: 0,
        deliveredCount: 0,
        droppedCount: 0,
        lastDropReason: "",
        connections: [],
      },
    ];
    const utils = renderCard();
    fireEvent.click(utils.getByTestId("mp-webhook-toggle"));

    fireEvent.click(await utils.findByTestId("mp-webhook-rotate-gh-in"));
    fireEvent.change(utils.getByTestId("mp-webhook-rotate-input-gh-in"), {
      target: { value: "rotated-secret-999" },
    });
    fireEvent.click(utils.getByTestId("mp-webhook-rotate-save-gh-in"));

    await waitFor(() =>
      expect(updateWebhook).toHaveBeenCalledWith("mira", "gh-in", {
        signingSecret: "rotated-secret-999",
      })
    );
    // Rotated plaintext is not reflected anywhere in the DOM.
    await waitFor(() =>
      expect(within(utils.container).queryByDisplayValue("rotated-secret-999")).toBeNull()
    );
    expect(utils.container.textContent).not.toContain("rotated-secret-999");
  });
});

describe("WebhooksCard · MCP (OAuth)", () => {
  const mcpEndpoint = (): WebhookEndpoint => ({
    endpointId: "claude",
    purpose: "",
    status: "enabled",
    createdTs: 0,
    token: "mock-token-222222222222",
    platform: "mcp_oauth",
    hasSigningSecret: false,
    lastReceivedTs: 0,
    deliveredCount: 0,
    droppedCount: 0,
    lastDropReason: "",
    connections: [
      {
        id: "mc-1",
        clientName: "Claude",
        createdTs: new Date(2024, 11, 26, 14, 18).getTime() / 1000,
        lastUsedTs: Date.now() / 1000 - 125,
      },
      {
        id: "mc-2",
        clientName: "",
        createdTs: new Date(2024, 11, 26, 15, 2).getTime() / 1000,
        lastUsedTs: 0,
      },
    ],
  });

  it("is created without a secret, and the form says how to connect", async () => {
    const utils = renderCard();
    fireEvent.click(utils.getByTestId("mp-webhook-toggle"));
    fireEvent.click(await utils.findByTestId("mp-webhook-add"));
    fireEvent.change(utils.getByTestId("mp-webhook-platform-select"), {
      target: { value: "mcp_oauth" },
    });
    expect(utils.getByText(w.helperMcpOauth)).toBeTruthy();
    fireEvent.change(utils.getByPlaceholderText(w.endpointIdPlaceholder), {
      target: { value: "claude" },
    });
    fireEvent.click(utils.getByTestId("mp-webhook-create"));
    await waitFor(() =>
      expect(createWebhook).toHaveBeenCalledWith("mira", {
        endpointId: "claude",
        purpose: "",
        platform: "mcp_oauth",
      })
    );
  });

  it("shows and copies the whole address, which holds no key", async () => {
    store = [mcpEndpoint()];
    const writeText = vi.fn(async () => {});
    vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
    const utils = renderCard();
    fireEvent.click(utils.getByTestId("mp-webhook-toggle"));
    expect(
      await utils.findByText(`${window.location.host}/mcp/mira/claude`)
    ).toBeTruthy();
    fireEvent.click(utils.getByText("複製網址"));
    await utils.findByText("已複製");
    expect(writeText.mock.calls).toEqual([
      [`${window.location.origin}/mcp/mira/claude`],
    ]);
    vi.unstubAllGlobals();
  });

  it("lists the connected tools and disconnects only the one that was pressed", async () => {
    store = [mcpEndpoint()];
    const utils = renderCard();
    fireEvent.click(utils.getByTestId("mp-webhook-toggle"));
    const claude = await utils.findByTestId("mp-webhook-tool-mc-1");
    expect(claude.textContent).toBe(
      "Claude2024/12/26 14:18 連接 · 2m 前送過訊息中斷連接"
    );
    expect(utils.getByTestId("mp-webhook-tool-mc-2").textContent).toBe(
      "未命名的工具2024/12/26 15:02 連接 · 還沒送過訊息中斷連接"
    );

    fireEvent.click(within(claude).getByText("中斷連接"));
    await waitFor(() =>
      expect(utils.queryByTestId("mp-webhook-tool-mc-1")).toBeNull()
    );
    expect(disconnectMcpTool.mock.calls).toEqual([["mira", "claude", "mc-1"]]);
    expect(utils.getByTestId("mp-webhook-tool-mc-2")).toBeTruthy();
  });

  it("says so when disconnecting fails, and keeps the tool in the list", async () => {
    store = [mcpEndpoint()];
    disconnectMcpTool.mockRejectedValueOnce(new Error("offline"));
    const utils = renderCard();
    fireEvent.click(utils.getByTestId("mp-webhook-toggle"));
    const claude = await utils.findByTestId("mp-webhook-tool-mc-1");
    fireEvent.click(within(claude).getByText("中斷連接"));
    expect(await within(claude).findByText("中斷失敗，請再試一次。")).toBeTruthy();
  });

  it("shows a tool allowed in another tab once the owner is back", async () => {
    const connected = mcpEndpoint();
    store = [{ ...connected, connections: [] }];
    const hasFocus = vi.spyOn(document, "hasFocus").mockReturnValue(false);
    const utils = renderCard();
    fireEvent.click(utils.getByTestId("mp-webhook-toggle"));
    await utils.findByText("複製網址");
    store = [connected];
    hasFocus.mockReturnValue(true);
    fireEvent.focus(window);
    expect(await utils.findByTestId("mp-webhook-tool-mc-1")).toBeTruthy();
    hasFocus.mockRestore();
  });
});
