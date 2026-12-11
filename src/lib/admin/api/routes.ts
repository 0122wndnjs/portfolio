import { billingRoutes } from "@/lib/admin/api/billing";
import type { Route } from "@/lib/admin/api/common";
import { deviceRoutes } from "@/lib/admin/api/devices";
import { documentRoutes } from "@/lib/admin/api/documents";
import { googleRoutes } from "@/lib/admin/api/google";
import { jkosRoutes } from "@/lib/admin/api/jkos";
import { productivityRoutes } from "@/lib/admin/api/productivity";
import { projectRoutes } from "@/lib/admin/api/projects";
import { reportRoutes } from "@/lib/admin/api/reports";
import { taskRoutes } from "@/lib/admin/api/tasks";
import { workspaceRoutes } from "@/lib/admin/api/workspace";

// 라우트 파일은 GET/POST 같은 정해진 이름만 내보낼 수 있어서 따로 둔다. /api/admin 과 /api/mcp 가 함께 쓴다.
export const adminRoutes: Route[] = [...projectRoutes, ...taskRoutes, ...billingRoutes, ...documentRoutes, ...workspaceRoutes, ...productivityRoutes, ...googleRoutes, ...deviceRoutes, ...jkosRoutes, ...reportRoutes];
