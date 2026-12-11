import "server-only";
import { authenticateDevice, runWithAuth } from "@/lib/admin/auth";
import { findRoute } from "@/lib/admin/api/router";
import { adminRoutes } from "@/lib/admin/api/routes";
import { errorResponse } from "@/lib/admin/http";
import { relyingParty } from "@/lib/admin/webauthn";

// Claude 커스텀 커넥터(원격 MCP, Streamable HTTP)용. 상태 없음, 읽기 전용, 기기 토큰(Bearer)만 받는다.
// 도구 이름·설명·스키마는 JKOS 앱의 jkos-mcp.mjs 와 같게 둔다.

type Args = Record<string, unknown>;
type Tool = { name: string; description: string; inputSchema: Record<string, unknown>; segments: (a: Args) => string[] };
type RpcId = string | number;

const str = (description: string) => ({ type: "string", description });
const schema = (properties: Record<string, unknown> = {}, required?: string[]) => ({ type: "object", properties, ...(required ? { required } : {}) });

export const TOOLS: Tool[] = [
  { name: "dashboard", description: "오늘 기준 요약: 진행 프로젝트 수, 기한 지난 작업 수, 확인 대기 작업, 7일 내 마감 작업, 미수금, 입금 예정·연체 청구.", inputSchema: schema(), segments: () => ["dashboard"] },
  { name: "list_projects", description: "진행·준비·보류 프로젝트 목록(작업 수·완료 수 포함). status='전체'면 완료·취소 포함.", inputSchema: schema({ q: str("이름·고객 검색어"), status: str("전체 | 준비 중 | 진행 중 | 보류 | 완료 | 취소") }), segments: () => ["projects"] },
  { name: "get_project", description: "프로젝트 상세(작업·미팅·청구·메모 포함).", inputSchema: schema({ project_id: str("프로젝트 id") }, ["project_id"]), segments: (a) => ["projects", String(a.project_id), "detail"] },
  { name: "list_tasks", description: "작업 목록. 기본은 완료 제외.", inputSchema: schema({ status: str("할 일 | 진행 중 | 확인 대기 | 완료"), project: str("프로젝트 id"), due: str("overdue | today | week 등"), includeClosed: { type: "boolean" } }), segments: () => ["tasks"] },
  { name: "list_meetings", description: "미팅 목록(최신순). project로 좁힐 수 있다.", inputSchema: schema({ project: str("프로젝트 id") }), segments: () => ["meetings"] },
  { name: "list_invoices", description: "청구와 입금 내역, 잔액·연체 여부.", inputSchema: schema(), segments: () => ["payments"] },
  { name: "search", description: "프로젝트·작업·미팅·메모 전체 검색.", inputSchema: schema({ q: str("검색어") }, ["q"]), segments: () => ["search"] },
  { name: "weekly_report", description: "이번 주 완료 작업·미팅 결정사항 보고 데이터.", inputSchema: schema(), segments: () => ["weekly-report"] },
];

const rpc = (id: RpcId | null, payload: { result: unknown } | { error: { code: number; message: string } }) =>
  Response.json({ jsonrpc: "2.0", id, ...payload }, { headers: { "Cache-Control": "no-store" } });
const rpcError = (id: RpcId | null, code: number, message: string) => rpc(id, { error: { code, message } });

/** 스키마에 있는 인자만 쿼리로 붙인다. 경로에 쓴 인자와 빈 값은 뺀다. */
function query(tool: Tool, args: Args) {
  const params = new URLSearchParams();
  for (const key of Object.keys(tool.inputSchema.properties as object)) {
    const value = args[key];
    if (key === "project_id" || value === undefined || value === null || value === "") continue;
    params.set(key, String(value));
  }
  const text = params.toString();
  return text ? `?${text}` : "";
}

async function callTool(request: Request, deviceId: string, tool: Tool, args: Args) {
  const segments = tool.segments(args);
  const match = findRoute(adminRoutes, "GET", segments);
  if (!match) return { content: [{ type: "text", text: "경로를 찾지 못했습니다." }], isError: true };
  const url = new URL(`/api/admin/${segments.map(encodeURIComponent).join("/")}${query(tool, args)}`, request.url);
  const { rpID } = await relyingParty();
  const response = await runWithAuth({ kind: "device", deviceId }, () =>
    match.route.handler({ request: new Request(url, { headers: request.headers }), url, params: match.params, body: {}, rpID }),
  ).catch((error) => errorResponse(error, "불러오지 못했습니다."));
  return { content: [{ type: "text", text: await response.text() }], isError: !response.ok };
}

export async function handleMcp(request: Request) {
  const device = await authenticateDevice(request);
  if (!device)
    return Response.json({ error: "기기 토큰이 필요합니다." }, { status: 401, headers: { "WWW-Authenticate": "Bearer" } });

  const message = await request.json().catch(() => undefined);
  if (message === undefined) return rpcError(null, -32700, "Parse error");
  if (!message || typeof message !== "object" || Array.isArray(message)) return rpcError(null, -32600, "Invalid Request");
  const { id, method, params } = message as { id?: RpcId | null; method?: unknown; params?: Args };
  // 알림(id 없음)과 클라이언트가 보낸 응답은 받기만 한다.
  if (id === undefined || id === null) return new Response(null, { status: 202 });
  if (typeof method !== "string") return "result" in message || "error" in message ? new Response(null, { status: 202 }) : rpcError(id, -32600, "Invalid Request");

  switch (method) {
    case "initialize":
      return rpc(id, {
        result: {
          protocolVersion: typeof params?.protocolVersion === "string" ? params.protocolVersion : "2025-06-18",
          capabilities: { tools: {} },
          serverInfo: { name: "jkos", version: "1.0.0" },
          instructions: "JKOS(개인 업무 OS)의 프로젝트·작업·미팅·청구 데이터를 읽는 도구예요. 모두 읽기 전용이에요.",
        },
      });
    case "ping":
      return rpc(id, { result: {} });
    case "tools/list":
      return rpc(id, { result: { tools: TOOLS.map(({ name, description, inputSchema }) => ({ name, description, inputSchema, annotations: { readOnlyHint: true } })) } });
    case "tools/call": {
      const tool = TOOLS.find((t) => t.name === params?.name);
      if (!tool) return rpcError(id, -32602, `Unknown tool: ${String(params?.name)}`);
      const args = (params?.arguments && typeof params.arguments === "object" ? params.arguments : {}) as Args;
      const missing = ((tool.inputSchema.required as string[] | undefined) ?? []).filter((key) => typeof args[key] !== "string" || !args[key]);
      if (missing.length) return rpcError(id, -32602, `Missing arguments: ${missing.join(", ")}`);
      return rpc(id, { result: await callTool(request, device.id, tool, args) });
    }
    default:
      return rpcError(id, -32601, `Method not found: ${method}`);
  }
}
