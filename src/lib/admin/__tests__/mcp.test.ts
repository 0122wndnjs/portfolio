import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined }) }));
vi.mock("@/lib/admin/webauthn", () => ({ relyingParty: async () => ({ rpID: "joowonkim.me", origin: "https://joowonkim.me" }) }));

const get = vi.fn();
vi.mock("@/lib/admin/db", () => ({ db: { prepare: () => ({ get, run: vi.fn(), all: vi.fn() }) } }));

type Ctx = { url: URL; params: Record<string, string>; body: Record<string, unknown>; request: Request };
vi.mock("@/lib/admin/api/routes", () => ({
  adminRoutes: [
    { method: "GET", path: "dashboard", handler: async () => Response.json({ overdue: 2 }) },
    { method: "GET", path: "projects/:id/detail", handler: async ({ params, url }: Ctx) => Response.json({ params, query: url.search }) },
    { method: "GET", path: "tasks", handler: async ({ url }: Ctx) => Response.json(Object.fromEntries(url.searchParams)) },
    { method: "GET", path: "payments", handler: async () => { throw new Error("db down"); } },
    { method: "PATCH", path: "tasks/:id", handler: async ({ params, body, request }: Ctx) => Response.json({ method: request.method, params, body }) },
    { method: "POST", path: "projects/:id/tasks", handler: async ({ params, body }: Ctx) => Response.json({ params, body }, { status: 201 }) },
    { method: "DELETE", path: "tasks/:id", handler: async () => Response.json({ deleted: true }) },
  ],
}));

let handleMcp: typeof import("../mcp").handleMcp;
beforeAll(async () => { ({ handleMcp } = await import("../mcp")); });
beforeEach(() => {
  get.mockReset();
  get.mockResolvedValue({ id: "d1", name: "Duet", last_used_at: new Date().toISOString(), expires_at: new Date(Date.now() + 86_400_000).toISOString() });
});

const call = (message: unknown, authorization: string | null = "Bearer jkos_ok") =>
  handleMcp(new Request("https://joowonkim.me/api/mcp", {
    method: "POST",
    headers: { "content-type": "application/json", ...(authorization ? { authorization } : {}) },
    body: JSON.stringify(message),
  }));
const rpc = (method: string, params?: unknown) => call({ jsonrpc: "2.0", id: 1, method, params });
const text = async (res: Response) => JSON.parse((await res.json()).result.content[0].text);

describe("handleMcp", () => {
  it("rejects requests without a device token", async () => {
    const res = await call({ jsonrpc: "2.0", id: 1, method: "tools/list" }, null);
    expect(res.status).toBe(401);
    expect(res.headers.get("www-authenticate")).toBe("Bearer");
    expect((await call({ jsonrpc: "2.0", id: 1, method: "tools/list" }, "Bearer nope")).status).toBe(401);
  });

  it("echoes the client protocol version on initialize", async () => {
    const body = await (await rpc("initialize", { protocolVersion: "2025-11-25" })).json();
    expect(body.result).toMatchObject({ protocolVersion: "2025-11-25", capabilities: { tools: {} }, serverInfo: { name: "jkos" } });
  });

  it("lists nine read-only tools and three non-destructive write tools", async () => {
    const { result } = await (await rpc("tools/list")).json();
    type T = { name: string; annotations: { readOnlyHint: boolean; destructiveHint?: boolean } };
    expect(result.tools.filter((t: T) => t.annotations.readOnlyHint)).toHaveLength(9);
    expect(result.tools.filter((t: T) => !t.annotations.readOnlyHint).map((t: T) => [t.name, t.annotations.destructiveHint])).toEqual([["create_task", false], ["update_task", false], ["start_code_job", false]]);
  });

  it("accepts notifications without a body and rejects unknown methods", async () => {
    expect((await call({ jsonrpc: "2.0", method: "notifications/initialized" })).status).toBe(202);
    expect((await (await rpc("resources/list")).json()).error.code).toBe(-32601);
  });

  it("runs a tool through the admin route", async () => {
    const res = await rpc("tools/call", { name: "dashboard", arguments: {} });
    expect(await text(res)).toEqual({ overdue: 2 });
  });

  it("puts path arguments in the path and the rest in the query", async () => {
    expect(await text(await rpc("tools/call", { name: "get_project", arguments: { project_id: "p1" } }))).toEqual({ params: { id: "p1" }, query: "" });
    expect(await text(await rpc("tools/call", { name: "list_tasks", arguments: { status: "진행 중", due: "" } }))).toEqual({ status: "진행 중" });
  });

  it("updates a task with only the changed fields, keeping display-only arguments out", async () => {
    const res = await rpc("tools/call", { name: "update_task", arguments: { task_id: "t1", task_title: "sign-up 페이지", status: "완료", due_date: "", title: undefined } });
    expect(await text(res)).toEqual({ method: "PATCH", params: { id: "t1" }, body: { status: "완료", due_date: "" } });
    const empty = (await (await rpc("tools/call", { name: "update_task", arguments: { task_id: "t1", task_title: "x" } })).json()).result;
    expect(empty.isError).toBe(true);
  });

  it("creates a task in the given project", async () => {
    const res = await rpc("tools/call", { name: "create_task", arguments: { project_id: "p1", title: "리뷰 반영", due_date: "2026-12-15" } });
    expect(await text(res)).toEqual({ params: { id: "p1" }, body: { title: "리뷰 반영", due_date: "2026-12-15" } });
  });

  it("reports missing arguments, unknown tools and route failures", async () => {
    expect((await (await rpc("tools/call", { name: "get_project", arguments: {} })).json()).error.code).toBe(-32602);
    expect((await (await rpc("tools/call", { name: "delete_everything" })).json()).error.code).toBe(-32602);
    const failed = (await (await rpc("tools/call", { name: "list_invoices" })).json()).result;
    expect(failed.isError).toBe(true);
  });
});
