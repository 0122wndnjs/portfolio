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
