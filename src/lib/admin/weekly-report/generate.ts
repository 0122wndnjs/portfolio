import "server-only";
import { db } from "@/lib/admin/db";
import { newId, now } from "@/lib/admin/api/common";
import { type AiInput, type AiOutput, parseJson, writeReport } from "./ai";
import { collectRepo } from "./github";
import { reportName, shortRange, weekRange } from "./naming";
import type { ReportContent, RoadmapRow, WorkRow } from "./types";

type Project = { id: string; name: string; report_name: string; report_title: string; repo_full_name: string; repo_branch: string; report_roadmap: string };

const at = (date: string) => new Date(`${date}T00:00:00+09:00`).toISOString();
const json = <T,>(s: unknown, fallback: T): T => { try { return typeof s === "string" ? JSON.parse(s) : fallback; } catch { return fallback; } };

export async function reportTargets() {
  return db.prepare(`SELECT id,name,report_name,report_title,repo_full_name,repo_branch,report_roadmap FROM projects WHERE weekly_report=TRUE AND kind IN ('외주','개인') AND status IN ('준비 중','진행 중','보류') ORDER BY name`).all() as Promise<Project[]>;
}

/** 한 프로젝트의 한 주 보고서를 만든다. 이미 확정된 보고서는 건드리지 않는다. */
/** engine "local": 자료만 모아 두고 맥(JKOS)이 구독 Claude로 쓴다. "gemini": 서버에서 바로 쓴다. */
export async function generateReport(projectId: string, weekStart: string, opts: { force?: boolean; engine?: "local" | "gemini" } = {}) {
  const project = await db.prepare(`SELECT id,name,report_name,report_title,repo_full_name,repo_branch,report_roadmap FROM projects WHERE id=?`).get(projectId) as Project | undefined;
  if (!project) throw new Error("프로젝트를 찾을 수 없습니다.");
  const r = weekRange(weekStart);
  const name = reportName(weekStart, project.report_name || project.name);
  const existing = await db.prepare(`SELECT id,status FROM weekly_reports WHERE project_id=? AND week_start=?`).get(projectId, weekStart) as { id: string; status: string } | undefined;
  if (existing && (existing.status === "confirmed" || (!opts.force && existing.status === "review"))) return { id: existing.id, skipped: true };
  const id = existing?.id ?? newId();
  const ts = now();
  if (existing) await db.prepare(`UPDATE weekly_reports SET status='generating',error=NULL,name=?,updated_at=? WHERE id=?`).run(name, ts, id);
  else await db.prepare(`INSERT INTO weekly_reports(id,project_id,week_start,name,status,created_at,updated_at) VALUES(?,?,?,?,'generating',?,?)`).run(id, projectId, weekStart, name, ts, ts);

  try {
    const [done, open, meetings, prevReport] = await Promise.all([
      db.prepare(`SELECT title,description FROM tasks WHERE project_id=? AND archived=0 AND status='완료' AND completed_at>=? AND completed_at<? ORDER BY completed_at`).all(projectId, at(r.start), at(r.nextStart)) as Promise<{ title: string; description: string }[]>,
      db.prepare(`SELECT title,status,due_date FROM tasks WHERE project_id=? AND archived=0 AND status<>'완료' ORDER BY COALESCE(due_date,'9999-12-31') LIMIT 40`).all(projectId) as Promise<{ title: string; status: string; due_date: string | null }[]>,
      db.prepare(`SELECT title,meeting_date AS date,agenda,decisions FROM meetings WHERE project_id=? AND meeting_date BETWEEN ? AND ? ORDER BY meeting_date`).all(projectId, r.start, r.nextEnd) as Promise<{ title: string; date: string; agenda: string; decisions: string }[]>,
      db.prepare(`SELECT content FROM weekly_reports WHERE project_id=? AND week_start=? AND status IN ('review','confirmed')`).get(projectId, r.prevStart) as Promise<{ content: string } | undefined>,
    ]);
    const prevRows = (json<Partial<ReportContent>>(prevReport?.content, {}).current ?? []).map(({ area, content, status }: WorkRow) => ({ area, content, status }));
    const repo = project.repo_full_name ? await collectRepo(project.repo_full_name, project.repo_branch || "main", r.start, r.end) : null;
    const input: AiInput = {
      project: project.report_title || project.name,
      range: shortRange(r.start, r.end), prevRange: shortRange(r.prevStart, r.prevEnd), nextRange: shortRange(r.nextStart, r.nextEnd),
      prevRows, repo, doneTasks: done, openTasks: open,
      meetings: meetings.map((m) => ({ title: m.title, date: m.date, notes: [m.agenda, m.decisions].filter(Boolean).join("\n") })),
    };
    if ((opts.engine ?? "local") === "local") {
      // error='local' = 맥 작성 대기 표시(상태 CHECK 제약 때문에 별도 상태 대신 사용)
      await db.prepare(`UPDATE weekly_reports SET content=?,error='local',updated_at=? WHERE id=?`).run(JSON.stringify(input), now(), id);
      return { id, name, skipped: false, queued: true };
    }
    await saveResult(id, project, input, await writeReport(input));
    return { id, name, skipped: false };
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    await db.prepare(`UPDATE weekly_reports SET status='failed',error=?,updated_at=? WHERE id=?`).run(message.slice(0, 1000), now(), id);
    throw e;
  }
}

async function saveResult(id: string, project: Project, input: AiInput, ai: AiOutput) {
  const title = project.report_title || project.name;
  const content: ReportContent = {
    title,
    heading: `${title.replace(/\s*(시스템\s*)?(고도화|개발|구축|리뉴얼)$/, "").toUpperCase()} 주간 개발 진행 보고서`,
    summary: ai.summary, prev: ai.prev, current: ai.current, achievement: ai.achievement,
    shots: [], issues: ai.issues, next: ai.next,
    roadmap: json<RoadmapRow[]>(project.report_roadmap, []),
  };
  const repo = input.repo;
  const sources = repo ? { commits: repo.commits, pulls: repo.pulls.map(({ number, title, url }) => ({ number, title, url })), truncated: repo.truncated } : { commits: [], pulls: [], truncated: false };
  await db.prepare(`UPDATE weekly_reports SET status='review',content=?,sources=?,error=NULL,updated_at=? WHERE id=?`).run(JSON.stringify(content), JSON.stringify(sources), now(), id);
}

/** 맥이 가져갈 작성 대기 보고서. 가져간 건 local:claimed 로 바꿔 두 번 쓰지 않는다. */
export async function claimLocalReports() {
  return db.prepare(`UPDATE weekly_reports SET error='local:claimed',updated_at=? WHERE status='generating' AND error='local' RETURNING id,name,content`).all(now()) as Promise<{ id: string; name: string; content: string }[]>;
}

/** 맥이 쓴 결과를 저장한다. 실패하면 failed 로 남긴다. */
export async function finishLocalReport(id: string, ok: boolean, text: string) {
  const row = await db.prepare(`SELECT r.content,p.id,p.name,p.report_name,p.report_title,p.repo_full_name,p.repo_branch,p.report_roadmap FROM weekly_reports r JOIN projects p ON p.id=r.project_id WHERE r.id=? AND r.status='generating' AND r.error LIKE 'local%'`).get(id) as (Project & { content: string }) | undefined;
  if (!row) return null;
  try {
    if (!ok) throw new Error(text || "맥에서 작성하지 못했습니다.");
    await saveResult(id, row, JSON.parse(row.content) as AiInput, parseJson(text));
    return true;
  } catch (e) {
    await db.prepare(`UPDATE weekly_reports SET status='failed',error=?,updated_at=? WHERE id=?`).run((e instanceof Error ? e.message : String(e)).slice(0, 1000), now(), id);
    return false;
  }
}

/** 맥이 하루 넘게 못 가져간 보고서는 Gemini로 만든다. */
export async function fallbackStaleLocal() {
  const stale = await db.prepare(`SELECT project_id,week_start FROM weekly_reports WHERE status='generating' AND error LIKE 'local%' AND updated_at<?`).all(new Date(Date.now() - 86_400_000).toISOString()) as { project_id: string; week_start: string }[];
  for (const r of stale) await generateReport(r.project_id, r.week_start, { force: true, engine: "gemini" }).catch(() => {});
}
