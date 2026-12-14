import { describe, expect, it } from "vitest";
import { timeline } from "@/lib/admin/jkos-timeline";

const cmd = (id: string, created_at: string, updated_at: string, result: string | null = null) =>
  ({ id, text: `q${id}`, status: result ? "done" : "queued", result, created_at, updated_at });

describe("timeline", () => {
  it("places a J.K reply at its completion time, after notifications that came in between", () => {
    const entries = timeline(
      [cmd("1", "2026-11-26T01:00:00Z", "2026-11-26T01:05:00Z", "답")],
      [{ id: "f", text: "알림", created_at: "2026-11-26T01:02:00Z" }],
    );
    expect(entries.map((e) => e.key)).toEqual(["c1", "ff", "r1"]);
  });

  it("skips replies for commands without a result and sorts across lists", () => {
    const entries = timeline(
      [cmd("2", "2026-11-26T02:00:00Z", "2026-11-26T02:00:00Z"), cmd("1", "2026-11-26T01:00:00Z", "2026-11-26T01:01:00Z", "")],
      [],
    );
    expect(entries.map((e) => e.key)).toEqual(["c1", "c2"]);
  });
});

describe("code jobs", () => {
  const job = (over: Partial<import("../jkos-timeline").CodeJob>) => ({ id: "j", name: "p", title: "t", stage: "plan", state: "running", round: 0, note: "", warn: "", pr: "", updated: 0, ...over });

  it("maps runner stages onto the six phone steps", async () => {
    const { jobStep } = await import("../jkos-timeline");
    expect(["setup", "plan", "build", "review", "fix", "test", "ready", "pr", "merged", "??"].map(jobStep)).toEqual([0, 0, 1, 2, 2, 3, 4, 5, 6, 0]);
  });

  it("keeps running and waiting jobs, drops old finished ones, max three", async () => {
    const { visibleJobs } = await import("../jkos-timeline");
    const now = 100_000;
    const jobs = [
      job({ id: "a", state: "waiting", updated: 0 }),
      job({ id: "b", state: "done", updated: now - 13 * 3600 }),
      job({ id: "c", state: "failed", updated: now - 3600 }),
      job({ id: "d", state: "running", updated: 0 }),
      job({ id: "e", state: "running", updated: 0 }),
    ];
    expect(visibleJobs(jobs, now).map((j) => j.id)).toEqual(["a", "c", "d"]);
  });
});

describe("attachments in the timeline", () => {
  it("keeps a message's attachments on my entry only", async () => {
    const { parseFiles, cleanName } = await import("@/lib/admin/jkos-files");
    const files = [{ id: "a".repeat(32), name: "shot.png", mime: "image/png" }];
    const [me, reply] = timeline([{ ...cmd("1", "2026-11-26T01:00:00Z", "2026-11-26T01:01:00Z", "봤어요"), files }], []);
    expect(me.files).toEqual(files);
    expect(reply.files).toBeUndefined();
    expect(parseFiles(JSON.stringify(files))).toEqual(files);
    expect(parseFiles("not json")).toEqual([]);
    expect(parseFiles(JSON.stringify([{ id: 1 }, null]))).toEqual([]);
    expect(cleanName("a/b\\c\u0000.png")).toBe("a_b_c_.png");
    expect(cleanName("   ")).toBe("file");
  });
});
