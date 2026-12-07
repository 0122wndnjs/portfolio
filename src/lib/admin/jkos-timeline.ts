export type JkCommand = { id: string; text: string; status: string; result: string | null; created_at: string; updated_at: string };
export type JkFeed = { id: string; text: string; created_at: string };
export type JkEntry = { key: string; kind: "me" | "reply" | "feed"; at: string; text: string; status: string };

/** 명령·J.K 답·알림을 시간순으로 합친다. 답은 완료 시각(updated_at)에 놓아 그 사이 알림 뒤에 보이게 한다. */
export function timeline(commands: JkCommand[], feed: JkFeed[]): JkEntry[] {
  return [
    ...commands.map((c) => ({ key: `c${c.id}`, kind: "me" as const, at: c.created_at, text: c.text, status: c.status })),
    ...commands.flatMap((c) => (c.result ? [{ key: `r${c.id}`, kind: "reply" as const, at: c.updated_at || c.created_at, text: c.result, status: c.status }] : [])),
    ...feed.map((f) => ({ key: `f${f.id}`, kind: "feed" as const, at: f.created_at, text: f.text, status: "" })),
  ].sort((a, b) => a.at.localeCompare(b.at));
}
