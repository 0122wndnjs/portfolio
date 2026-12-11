import "server-only";
import { authenticateDevice, runWithAuth } from "@/lib/admin/auth";
import type { Method } from "@/lib/admin/api/common";
import { findRoute } from "@/lib/admin/api/router";
import { adminRoutes } from "@/lib/admin/api/routes";
import { errorResponse } from "@/lib/admin/http";
import { relyingParty } from "@/lib/admin/webauthn";

// Claude 커스텀 커넥터(원격 MCP, Streamable HTTP)용. 상태 없음, 기기 토큰(Bearer)만 받는다.
// 도구 이름·설명·스키마는 JKOS 앱의 jkos-mcp.mjs 를 따른다.
// 쓰기 도구는 되돌릴 수 있는 것(작업 추가, 상태·제목·마감·우선순위 수정)만 연다. 승인은 Duet의 도구 승인 카드가 맡는다.

type Args = Record<string, unknown>;
type Tool = {
  name: string;
  description: string;
  inputSchema: { type: "object"; properties: Record<string, unknown>; required?: string[] };
  method: Method;
  /** 관리자 API 경로. ":키"는 같은 이름의 인자로 채운다. */
  path: string;
  /** 서버로 보내지 않는 인자(승인 카드 표시용 등) */
  omit?: string[];
};
type RpcId = string | number;

const str = (description: string) => ({ type: "string", description });
const schema = (properties: Record<string, unknown> = {}, required?: string[]) => ({ type: "object" as const, properties, ...(required ? { required } : {}) });

export const TOOLS: Tool[] = [
  { name: "dashboard", method: "GET", path: "dashboard", description: "오늘 기준 요약: 진행 프로젝트 수, 기한 지난 작업 수, 확인 대기 작업, 7일 내 마감 작업, 미수금, 입금 예정·연체 청구.", inputSchema: schema() },
  { name: "list_projects", method: "GET", path: "projects", description: "진행·준비·보류 프로젝트 목록(작업 수·완료 수 포함). status='전체'면 완료·취소 포함.", inputSchema: schema({ q: str("이름·고객 검색어"), status: str("전체 | 준비 중 | 진행 중 | 보류 | 완료 | 취소") }) },
  { name: "get_project", method: "GET", path: "projects/:project_id/detail", description: "프로젝트 상세(작업·미팅·청구·메모 포함).", inputSchema: schema({ project_id: str("프로젝트 id") }, ["project_id"]) },
  { name: "list_tasks", method: "GET", path: "tasks", description: "작업 목록. 기본은 완료 제외.", inputSchema: schema({ status: str("할 일 | 진행 중 | 확인 대기 | 완료"), project: str("프로젝트 id"), due: str("overdue | today | week 등"), includeClosed: { type: "boolean" } }) },
  { name: "list_meetings", method: "GET", path: "meetings", description: "미팅 목록(최신순). project로 좁힐 수 있다.", inputSchema: schema({ project: str("프로젝트 id") }) },
  { name: "list_invoices", method: "GET", path: "payments", description: "청구와 입금 내역, 잔액·연체 여부.", inputSchema: schema() },
  { name: "search", method: "GET", path: "search", description: "프로젝트·작업·미팅·메모 전체 검색.", inputSchema: schema({ q: str("검색어") }, ["q"]) },
  { name: "weekly_report", method: "GET", path: "weekly-report", description: "이번 주 완료 작업·미팅 결정사항 보고 데이터.", inputSchema: schema() },
  {
    name: "create_task", method: "POST", path: "projects/:project_id/tasks",
    description: "프로젝트에 작업을 추가한다. 실행 전에 사용자 승인을 받는다.",
    inputSchema: schema({ project_id: str("프로젝트 id (list_projects로 찾기)"), title: str("작업 제목"), due_date: str("YYYY-MM-DD"), priority: str("낮음 | 보통 | 높음"), description: str("설명") }, ["project_id", "title"]),
  },
  {
    name: "update_task", method: "PATCH", path: "tasks/:task_id", omit: ["task_title"],
    description: "작업의 상태·제목·마감·우선순위를 바꾼다. 바꿀 항목만 보낸다. due_date를 빈 문자열로 보내면 마감을 지운다. 실행 전에 사용자 승인을 받는다.",
    inputSchema: schema({ task_id: str("작업 id"), task_title: str("승인 카드에 보일 작업 이름"), status: str("할 일 | 진행 중 | 확인 대기 | 완료"), title: str("새 제목"), due_date: str("YYYY-MM-DD"), priority: str("낮음 | 보통 | 높음") }, ["task_id", "task_title"]),
  },
  {
    name: "start_code_job", method: "POST", path: "jkos/jobs",
    description: "코드 수정을 맥 JKOS 작업실 실행기에 맡긴다. 맥이 전용 워크트리에서 기획→구현(Claude)→검토(Codex)→테스트까지 하고, PR·머지는 사용자 폰의 J.K 탭 승인 카드로 따로 묻는다. 레포가 연결된 프로젝트만 된다. 실행 전에 사용자 승인을 받는다.",
    inputSchema: schema({ project_id: str("프로젝트 id (list_projects)"), request: str("수정 요청. 화면·파일·기대 결과 등 맥락을 붙여 구체적으로") }, ["project_id", "request"]),
  },
  {
    name: "list_code_jobs", method: "GET", path: "jkos/jobs",
    description: "작업실 코드 작업 최근 10개: 단계(setup·plan·build·review·fix·test·ready=PR 대기·pr=머지 대기·merged), 상태(running·waiting·stopped·failed·done), PR 주소.",
    inputSchema: schema({}),
  },
];

const annotations = (tool: Tool) =>
  tool.method === "GET" ? { readOnlyHint: true } : { readOnlyHint: false, destructiveHint: false, idempotentHint: tool.method === "PATCH" };

const rpc = (id: RpcId | null, payload: { result: unknown } | { error: { code: number; message: string } }) =>
  Response.json({ jsonrpc: "2.0", id, ...payload }, { headers: { "Cache-Control": "no-store" } });
const rpcError = (id: RpcId | null, code: number, message: string) => rpc(id, { error: { code, message } });

/** 경로·omit 에 쓰지 않은, 스키마에 있는 인자만 고른다. 읽기는 빈 값도 뺀다(쓰기의 "" 는 값 지우기). */
function rest(tool: Tool, args: Args) {
  const skip = new Set([...(tool.path.match(/:(\w+)/g) ?? []).map((p) => p.slice(1)), ...(tool.omit ?? [])]);
  return Object.fromEntries(
    Object.keys(tool.inputSchema.properties)
      .filter((key) => !skip.has(key) && args[key] !== undefined && args[key] !== null && (tool.method !== "GET" || args[key] !== ""))
      .map((key) => [key, args[key]]),
  );
}

async function callTool(request: Request, deviceId: string, tool: Tool, args: Args) {
  const segments = tool.path.split("/").map((part) => (part.startsWith(":") ? String(args[part.slice(1)]) : part));
  const match = findRoute(adminRoutes, tool.method, segments);
  if (!match) return { content: [{ type: "text", text: "경로를 찾지 못했습니다." }], isError: true };
  const fields = rest(tool, args);
  if (tool.method === "PATCH" && !Object.keys(fields).length) return { content: [{ type: "text", text: "바꿀 항목이 없습니다." }], isError: true };
  const search = tool.method === "GET" ? new URLSearchParams(Object.entries(fields).map(([k, v]) => [k, String(v)])).toString() : "";
  const url = new URL(`/api/admin/${segments.map(encodeURIComponent).join("/")}${search ? `?${search}` : ""}`, request.url);
  const { rpID } = await relyingParty();
  const response = await runWithAuth({ kind: "device", deviceId }, () =>
    match.route.handler({
      request: new Request(url, { method: tool.method, headers: request.headers }),
      url,
      params: match.params,
      body: tool.method === "GET" ? {} : fields,
      rpID,
    }),
  ).catch((error) => errorResponse(error, tool.method === "GET" ? "불러오지 못했습니다." : "저장하지 못했습니다."));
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
          serverInfo: { name: "jkos", version: "1.2.0" },
          instructions: "JKOS(개인 업무 OS)의 프로젝트·작업·미팅·청구 데이터를 읽고, 사용자 승인을 받아 작업을 추가·수정하는 도구예요. 삭제와 청구 변경은 할 수 없어요.",
        },
      });
    case "ping":
      return rpc(id, { result: {} });
    case "tools/list":
      return rpc(id, { result: { tools: TOOLS.map((tool) => ({ name: tool.name, description: tool.description, inputSchema: tool.inputSchema, annotations: annotations(tool) })) } });
    case "tools/call": {
      const tool = TOOLS.find((t) => t.name === params?.name);
      if (!tool) return rpcError(id, -32602, `Unknown tool: ${String(params?.name)}`);
      const args = (params?.arguments && typeof params.arguments === "object" ? params.arguments : {}) as Args;
      const missing = (tool.inputSchema.required ?? []).filter((key) => typeof args[key] !== "string" || !args[key]);
      if (missing.length) return rpcError(id, -32602, `Missing arguments: ${missing.join(", ")}`);
      return rpc(id, { result: await callTool(request, device.id, tool, args) });
    }
    default:
      return rpcError(id, -32601, `Method not found: ${method}`);
  }
}
