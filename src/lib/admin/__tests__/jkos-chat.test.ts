import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined }) }));
vi.mock("@/lib/admin/webauthn", () => ({ relyingParty: async () => ({ rpID: "joowonkim.me", origin: "https://joowonkim.me" }) }));
vi.mock("@/lib/admin/google", () => ({ docText: vi.fn(), meetingNotes: vi.fn() }));
vi.mock("@/lib/admin/weekly-report/github", () => ({ gh: vi.fn() }));
vi.mock("@/lib/admin/weekly-report/ai", () => ({ SYSTEM: "", prompt: () => "" }));
vi.mock("@/lib/admin/weekly-report/generate", () => ({ claimLocalReports: vi.fn(async () => []), finishLocalReport: vi.fn() }));
vi.mock("@/lib/admin/settings", () => ({ getSetting: vi.fn(async () => undefined), setSetting: vi.fn() }));

const queries: string[] = [];
const get = vi.fn();
const run = vi.fn();
const all = vi.fn();
vi.mock("@/lib/admin/db", () => ({
  db: { prepare: (sql: string) => { queries.push(sql); return { get, run, all }; } },
}));

type Ctx = Parameters<typeof import("../api/jkos").jkosRoutes[number]["handler"]>[0];
let jkos: typeof import("../api/jkos");
let auth: typeof import("../auth");
beforeAll(async () => {
  jkos = await import("../api/jkos");
  auth = await import("../auth");
});
beforeEach(() => {
  queries.length = 0;
  for (const fn of [get, run, all]) fn.mockReset();
  run.mockResolvedValue({ changes: 1 });
  all.mockResolvedValue([]);
});

const route = (method: string, path: string) => jkos.jkosRoutes.find((r) => r.method === method && r.path === path)!;
const ctx = (body: Record<string, unknown> = {}, params: Record<string, string> = {}) =>
  ({ request: new Request("https://joowonkim.me"), url: new URL("https://joowonkim.me"), params, body, rpID: "joowonkim.me" }) as Ctx;
const asSession = <T>(fn: () => Promise<T>) => auth.runWithAuth({ kind: "session" }, fn);
const asDevice = <T>(fn: () => Promise<T>) => auth.runWithAuth({ kind: "device", deviceId: "d1" }, fn);

describe("GET jkos/chat", () => {
  it("is read-only and returns commands, feed and pending approvals", async () => {
    all.mockResolvedValueOnce([{ id: "c1" }]).mockResolvedValueOnce([{ id: "f1" }]).mockResolvedValueOnce([{ id: "a1" }]);
    const res = await asSession(() => route("GET", "jkos/chat").handler(ctx()));
    expect(await res.json()).toEqual({ commands: [{ id: "c1", files: [] }], feed: [{ id: "f1" }], approvals: [{ id: "a1" }], jobs: [] });
    expect(queries.every((q) => q.trimStart().startsWith("SELECT"))).toBe(true);
    expect(queries.find((q) => q.includes("jkos_approvals"))).toContain("status='pending'");
  });

  it("still answers when the feed table is missing", async () => {
    all.mockResolvedValueOnce([]).mockRejectedValueOnce(new Error("no table")).mockResolvedValueOnce([]);
    const res = await asSession(() => route("GET", "jkos/chat").handler(ctx()));
    expect((await res.json()).feed).toEqual([]);
  });
});

describe("POST jkos/chat", () => {
  it("queues trimmed text and returns its id", async () => {
    const res = await asSession(() => route("POST", "jkos/chat").handler(ctx({ text: "  할 일 정리해줘  " })));
    const { id } = await res.json();
    expect(id).toMatch(/^[0-9a-f]{32}$/);
    expect(run).toHaveBeenCalledWith(id, "할 일 정리해줘", expect.any(String), expect.any(String));
  });

  it.each([[""], ["   "], ["x".repeat(4001)], [123], [undefined]])("rejects %j with 400", async (text) => {
    await expect(route("POST", "jkos/chat").handler(ctx({ text }))).rejects.toMatchObject({ status: 400 });
    expect(run).not.toHaveBeenCalled();
  });

  it("accepts exactly 4000 chars", async () => {
    await route("POST", "jkos/chat").handler(ctx({ text: "x".repeat(4000) }));
    expect(run).toHaveBeenCalledTimes(1);
  });
});

describe("attachments", () => {
  const fid = "a".repeat(32);
  const b64 = (n: number) => Buffer.alloc(n, 1).toString("base64");

  it("stores an allowed file and returns its id and size", async () => {
    const res = await route("POST", "jkos/files").handler(ctx({ name: "../shot.png", mime: "image/png", data: b64(10) }));
    const body = await res.json();
    expect(body).toMatchObject({ name: ".._shot.png", mime: "image/png", size: 10 });
    expect(body.id).toMatch(/^[0-9a-f]{32}$/);
    expect(run).toHaveBeenCalledWith(body.id, ".._shot.png", "image/png", 10, b64(10), expect.any(String));
  });

  it.each([
    [{ name: "x.html", mime: "text/html", data: b64(10) }],
    [{ name: "x.svg", mime: "image/svg+xml", data: b64(10) }],
    [{ name: "x.png", mime: "image/png", data: "" }],
    [{ name: "x.png", mime: "image/png", data: "not base64!" }],
    [{ name: "big.png", mime: "image/png", data: b64(3 * 1024 * 1024 + 3) }],
  ])("rejects %#", async (body) => {
    await expect(route("POST", "jkos/files").handler(ctx(body))).rejects.toMatchObject({ status: 400 });
    expect(run).not.toHaveBeenCalled();
  });

  it("queues a message with only attachments", async () => {
    get.mockResolvedValueOnce({ id: fid, name: "shot.png", mime: "image/png" });
    const res = await route("POST", "jkos/chat").handler(ctx({ text: "", files: [fid] }));
    const { id } = await res.json();
    expect(run).toHaveBeenCalledWith(id, "", expect.any(String), expect.any(String), JSON.stringify([{ id: fid, name: "shot.png", mime: "image/png" }]));
  });

  it("rejects expired attachments and too many attachments", async () => {
    get.mockResolvedValueOnce(undefined);
    await expect(route("POST", "jkos/chat").handler(ctx({ text: "봐 줘", files: [fid] }))).rejects.toMatchObject({ status: 400 });
    const many = Array.from({ length: 9 }, (_, i) => String(i).padStart(32, "0"));
    await expect(route("POST", "jkos/chat").handler(ctx({ text: "봐 줘", files: many }))).rejects.toMatchObject({ status: 400 });
    expect(run).not.toHaveBeenCalled();
  });

  it("serves a file with its type and a sandbox policy", async () => {
    get.mockResolvedValueOnce({ name: "견적.pdf", mime: "application/pdf", data: b64(4) });
    const res = await route("GET", "jkos/files/:id").handler(ctx({}, { id: fid }));
    expect(res.headers.get("content-type")).toBe("application/pdf");
    expect(res.headers.get("content-security-policy")).toContain("sandbox");
    expect(res.headers.get("content-disposition")).toContain(encodeURIComponent("견적.pdf"));
    expect(new Uint8Array(await res.arrayBuffer())).toHaveLength(4);
    await expect(route("GET", "jkos/files/:id").handler(ctx({}, { id: "../etc" }))).rejects.toMatchObject({ status: 404 });
  });

  it("hands commands to the Mac with parsed attachments", async () => {
    const row = { id: "c1", text: "봐 줘", created_at: "t", files: JSON.stringify([{ id: fid, name: "a.png", mime: "image/png" }]) };
    all.mockImplementation(async () => (queries.at(-1)?.includes("SET status='running'") ? [row] : []));
    const res = await asDevice(() => route("GET", "jkos/commands").handler(ctx()));
    expect((await res.json()).commands[0].files).toEqual([{ id: fid, name: "a.png", mime: "image/png" }]);
  });
});

describe("POST jkos/transcribe", () => {
  it("rejects formats Gemini cannot take", async () => {
    await expect(route("POST", "jkos/transcribe").handler(ctx({ mime: "video/mp4", audio: "AAAA" }))).rejects.toMatchObject({ status: 400 });
  });

  it("returns the transcript", async () => {
    vi.stubEnv("GEMINI_API_KEY", "k");
    const fetch = vi.fn(async () => Response.json({ candidates: [{ content: { parts: [{ text: " 오늘 일정 알려 줘 \n" }] } }] }));
    vi.stubGlobal("fetch", fetch);
    const res = await route("POST", "jkos/transcribe").handler(ctx({ mime: "audio/mp4", audio: "AAAA" }));
    expect(await res.json()).toEqual({ text: "오늘 일정 알려 줘" });
    expect(JSON.parse(String((fetch.mock.calls[0] as unknown as [string, RequestInit])[1].body)).contents[0].parts[1].inline_data).toEqual({ mime_type: "audio/mp4", data: "AAAA" });
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });
});

describe("POST jkos/approvals/:id/decide", () => {
  it("decides only pending approvals", async () => {
    get.mockResolvedValueOnce({ summary: "작업 완료 처리" });
    const res = await route("POST", "jkos/approvals/:id/decide").handler(ctx({ approve: true }, { id: "abc123" }));
    expect(await res.json()).toEqual({ ok: true, summary: "작업 완료 처리" });
    expect(get).toHaveBeenCalledWith("approved", expect.any(String), "abc123", expect.any(String), expect.any(String));
    expect(queries.at(-1)).toContain("status='pending'");
  });

  it("treats an empty summary as a successful decision, not 409", async () => {
    get.mockResolvedValueOnce({ summary: "" });
    const res = await route("POST", "jkos/approvals/:id/decide").handler(ctx({ approve: false }, { id: "abc123" }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, summary: "" });
  });

  it("returns 409 when already decided or expired (second click loses)", async () => {
    get.mockResolvedValueOnce(undefined);
    await expect(route("POST", "jkos/approvals/:id/decide").handler(ctx({ approve: false }, { id: "abc123" }))).rejects.toMatchObject({ status: 409 });
  });

  it("requires a boolean approve", async () => {
    await expect(route("POST", "jkos/approvals/:id/decide").handler(ctx({ approve: "yes" }, { id: "abc123" }))).rejects.toMatchObject({ status: 400 });
    expect(get).not.toHaveBeenCalled();
  });
});

describe("mac-only pull routes", () => {
  it.each([["jkos/commands"], ["jkos/approvals"], ["jkos/reports"]])("%s: session gets 403 without touching the DB", async (path) => {
    await expect(asSession(() => route("GET", path).handler(ctx()))).rejects.toMatchObject({ status: 403, code: "device_only" });
    expect(queries).toEqual([]);
  });

  it.each([["jkos/commands"], ["jkos/approvals"], ["jkos/reports"]])("%s: device token passes", async (path) => {
    const res = await asDevice(() => route("GET", path).handler(ctx()));
    expect(res.status).toBe(200);
  });
});

describe("POST jkos/notify", () => {
  it("stores the text in the feed", async () => {
    await route("POST", "jkos/notify").handler(ctx({ text: "승인 처리됨" }));
    expect(queries.some((q) => q.includes("INSERT INTO jkos_feed"))).toBe(true);
    expect(run).toHaveBeenCalledWith(expect.any(String), "승인 처리됨", expect.any(String));
  });

  it("still sends the Telegram message when the feed insert fails", async () => {
    const settings = await import("@/lib/admin/settings");
    vi.mocked(settings.getSetting).mockResolvedValueOnce("42");
    vi.stubEnv("TELEGRAM_BOT_TOKEN", "t");
    const fetch = vi.fn(async () => new Response("{}"));
    vi.stubGlobal("fetch", fetch);
    run.mockRejectedValueOnce(new Error("no table"));
    const res = await route("POST", "jkos/notify").handler(ctx({ text: "알림" }));
    expect(res.status).toBe(200);
    expect(fetch).toHaveBeenCalledTimes(1);
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });
});

describe("web push routes", () => {
  const sub = { endpoint: "https://web.push.apple.com/QGxyz", keys: { p256dh: "B".repeat(87), auth: "a".repeat(22) } };

  it("accepts only browser push service endpoints", () => {
    expect(jkos.isPushEndpoint("https://web.push.apple.com/abc")).toBe(true);
    expect(jkos.isPushEndpoint("https://fcm.googleapis.com/fcm/send/abc")).toBe(true);
    expect(jkos.isPushEndpoint("http://web.push.apple.com/abc")).toBe(false);
    expect(jkos.isPushEndpoint("https://evil.com/web.push.apple.com")).toBe(false);
    expect(jkos.isPushEndpoint("https://push.apple.com.evil.com/x")).toBe(false);
    expect(jkos.isPushEndpoint("http://169.254.169.254/latest")).toBe(false);
  });

  it("stores a valid subscription when VAPID keys are set", async () => {
    vi.stubEnv("VAPID_PUBLIC_KEY", "pub");
    vi.stubEnv("VAPID_PRIVATE_KEY", "priv");
    const res = await route("POST", "jkos/push").handler(ctx(sub));
    expect(res.status).toBe(200);
    expect(run).toHaveBeenCalledWith(sub.endpoint, sub.keys.p256dh, sub.keys.auth, expect.any(String));
    vi.unstubAllEnvs();
  });

  it("rejects a non-push endpoint before touching the DB", async () => {
    await expect(route("POST", "jkos/push").handler(ctx({ ...sub, endpoint: "https://example.com/x" }))).rejects.toMatchObject({ status: 400 });
    expect(queries).toEqual([]);
  });
});

describe("POST jkos/approvals", () => {
  it("no longer needs Telegram: saves the approval for the mobile tab", async () => {
    const res = await route("POST", "jkos/approvals").handler(ctx({ id: "abc123def", summary: "작업 생성" }));
    expect(res.status).toBe(200);
    expect(run).toHaveBeenCalledWith("abc123def", null, "작업 생성", expect.any(String));
  });
});

describe("code job routes", () => {
  it("job approvals (id job…) stay open for a day, others for 30 minutes", async () => {
    get.mockResolvedValueOnce({ summary: "PR 올릴까요?" });
    await route("POST", "jkos/approvals/:id/decide").handler(ctx({ approve: true }, { id: "jobabc" }));
    const [, , , short, long] = get.mock.calls[0] as string[];
    const minutesAgo = (iso: string) => (Date.now() - Date.parse(iso)) / 60_000;
    expect(Math.round(minutesAgo(short))).toBe(30);
    expect(Math.round(minutesAgo(long))).toBe(24 * 60);
    expect(queries.at(-1)).toContain("id LIKE 'job%'");
  });

  it("POST jkos/jobs queues a /job command for the Mac", async () => {
    const res = await asSession(() => route("POST", "jkos/jobs").handler(ctx({ project_id: "p_1", request: "  린트 고쳐 줘 " })));
    const { id, queued } = await res.json();
    expect(queued).toBe(true);
    expect(run).toHaveBeenCalledWith(id, "/job p_1 린트 고쳐 줘", expect.any(String), expect.any(String));
  });

  it.each([[{ request: "x" }], [{ project_id: "a b", request: "x" }], [{ project_id: "p", request: " " }], [{ project_id: "p", request: "x".repeat(3901) }]])(
    "POST jkos/jobs rejects %j", async (body) => {
      await expect(route("POST", "jkos/jobs").handler(ctx(body))).rejects.toMatchObject({ status: 400 });
      expect(run).not.toHaveBeenCalled();
    });

  it("job state upload is Mac-only and capped at 10 jobs", async () => {
    await expect(asSession(() => route("POST", "jkos/jobs/state").handler(ctx({ jobs: [] })))).rejects.toMatchObject({ status: 403 });
    const settings = await import("@/lib/admin/settings");
    const jobs = Array.from({ length: 12 }, (_, i) => ({ id: `j${i}` }));
    await asDevice(() => route("POST", "jkos/jobs/state").handler(ctx({ jobs })));
    expect(JSON.parse(vi.mocked(settings.setSetting).mock.calls.at(-1)![1])).toHaveLength(10);
  });

  it("GET jkos/jobs survives a broken setting", async () => {
    const settings = await import("@/lib/admin/settings");
    vi.mocked(settings.getSetting).mockResolvedValueOnce("{oops");
    const res = await route("GET", "jkos/jobs").handler(ctx());
    expect(await res.json()).toEqual({ jobs: [] });
  });
});
