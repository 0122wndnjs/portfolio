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
    expect(await push("J.K", "hi")).toBe(0);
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
    expect(await push("확인 필요", "x".repeat(500))).toBe(1);
    expect(sendNotification).toHaveBeenCalledTimes(3);
    expect(JSON.parse(sendNotification.mock.calls[0][1]).body).toHaveLength(300);
    expect(run).toHaveBeenCalledTimes(1);
    expect(run).toHaveBeenCalledWith("gone");
    vi.unstubAllEnvs();
  });

  it("turns a Telegram HTML message into a plain push with the first line as title", async () => {
    vi.stubEnv("VAPID_PUBLIC_KEY", "pub");
    vi.stubEnv("VAPID_PRIVATE_KEY", "priv");
    const { pushMessage } = await import("../push");
    all.mockResolvedValueOnce([{ endpoint: "ok", p256dh: "k", auth: "a" }]);
    sendNotification.mockResolvedValueOnce({});
    await pushMessage('⏰ <b>마감 임박</b>\n• <a href="https://x/admin">A &amp; B &lt;v2&gt;</a> <i>오늘</i>', "/admin");
    expect(JSON.parse(sendNotification.mock.calls.at(-1)![1])).toEqual({ title: "⏰ 마감 임박", body: "• A & B <v2> 오늘", url: "/admin" });
    vi.unstubAllEnvs();
  });
});
