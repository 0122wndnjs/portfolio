import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const run = vi.fn(async () => ({ changes: 1 }));
const all = vi.fn();
vi.mock("@/lib/admin/db", () => ({ db: { prepare: () => ({ run, all }) } }));
const sendNotification = vi.fn();
vi.mock("web-push", () => {
  class WebPushError extends Error {
    constructor(public statusCode: number) { super("push"); }
  }
  return { sendNotification, WebPushError };
});

describe("push", () => {
  it("does nothing without VAPID keys", async () => {
    const { push } = await import("../push");
    await push("J.K", "hi");
    expect(all).not.toHaveBeenCalled();
  });

  it("sends to every device and drops only expired subscriptions", async () => {
    vi.stubEnv("VAPID_PUBLIC_KEY", "pub");
    vi.stubEnv("VAPID_PRIVATE_KEY", "priv");
    const { WebPushError } = await import("web-push");
    const { push } = await import("../push");
    all.mockResolvedValueOnce([
      { endpoint: "ok", p256dh: "k", auth: "a" },
      { endpoint: "gone", p256dh: "k", auth: "a" },
      { endpoint: "flaky", p256dh: "k", auth: "a" },
    ]);
    sendNotification
      .mockResolvedValueOnce({})
      .mockRejectedValueOnce(new (WebPushError as unknown as new (s: number) => Error)(410))
      .mockRejectedValueOnce(new (WebPushError as unknown as new (s: number) => Error)(500));
    await push("확인 필요", "x".repeat(500));
    expect(sendNotification).toHaveBeenCalledTimes(3);
    expect(JSON.parse(sendNotification.mock.calls[0][1]).body).toHaveLength(300);
    expect(run).toHaveBeenCalledTimes(1);
    expect(run).toHaveBeenCalledWith("gone");
    vi.unstubAllEnvs();
  });
});
