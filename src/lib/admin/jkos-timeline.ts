import type { JkFile } from "./jkos-files";

export type JkCommand = { id: string; text: string; status: string; result: string | null; created_at: string; updated_at: string; files?: JkFile[] };
export type JkFeed = { id: string; text: string; created_at: string };
/** 맥 작업실 실행기의 코드 작업 요약(맥이 서버에 올린 그대로). updated 는 초 단위. */
export type CodeJob = { id: string; name: string; title: string; stage: string; state: string; round: number; note: string; warn: string; pr: string; updated: number };

/** 폰에 보여 줄 단계: 기획·구현·검토·테스트·PR·머지. 준비는 기획에, 수정은 검토에 묶는다. */
export const JOB_STEPS = ["기획", "구현", "검토", "테스트", "PR", "머지"] as const;
const STEP_AT: Record<string, number> = { setup: 0, plan: 0, build: 1, review: 2, fix: 2, test: 3, ready: 4, pr: 5, merged: 6 };
export const jobStep = (stage: string) => STEP_AT[stage] ?? 0;

/** 진행 중·승인 대기는 늘, 나머지는 12시간 안에 바뀐 것만. 최대 3개. */
export const visibleJobs = (jobs: CodeJob[], nowSec: number) =>
  jobs.filter((j) => j.state === "running" || j.state === "waiting" || nowSec - j.updated < 12 * 3600).slice(0, 3);

export type JkEntry = { key: string; kind: "me" | "reply" | "feed"; at: string; text: string; status: string; files?: JkFile[] };

/** 명령·J.K 답·알림을 시간순으로 합친다. 답은 완료 시각(updated_at)에 놓아 그 사이 알림 뒤에 보이게 한다. */
export function timeline(commands: JkCommand[], feed: JkFeed[]): JkEntry[] {
  return [
    ...commands.map((c) => ({ key: `c${c.id}`, kind: "me" as const, at: c.created_at, text: c.text, status: c.status, files: c.files ?? [] })),
    ...commands.flatMap((c) => (c.result ? [{ key: `r${c.id}`, kind: "reply" as const, at: c.updated_at || c.created_at, text: c.result, status: c.status }] : [])),
    ...feed.map((f) => ({ key: `f${f.id}`, kind: "feed" as const, at: f.created_at, text: f.text, status: "" })),
  ].sort((a, b) => a.at.localeCompare(b.at));
}
