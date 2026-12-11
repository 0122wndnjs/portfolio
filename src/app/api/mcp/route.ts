import { handleMcp } from "@/lib/admin/mcp";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = (request: Request) => handleMcp(request);

// 상태 없는 서버라 SSE 스트림과 세션 종료는 지원하지 않는다.
const notAllowed = () => new Response(null, { status: 405, headers: { Allow: "POST" } });
export const GET = notAllowed;
export const DELETE = notAllowed;
