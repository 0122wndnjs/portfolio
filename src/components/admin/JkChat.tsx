"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { FiBell, FiSend } from "react-icons/fi";
import { api, ApiError } from "@/components/admin/api";
import { JOB_STEPS, jobStep, timeline, visibleJobs, type CodeJob, type JkCommand, type JkFeed } from "@/lib/admin/jkos-timeline";

type Approval = { id: string; summary: string; created_at: string };
type Chat = { commands: JkCommand[]; feed: JkFeed[]; approvals: Approval[]; jobs?: CodeJob[] };
type Outgoing = { key: string; id?: string; text: string; failed?: boolean; created_at: string };

const STATUS: Record<string, string> = { queued: "대기", running: "처리 중", done: "완료", failed: "실패", expired: "만료" };
const POLL_MS = 5000;
const SW_SCOPE = "/admin/";

/** VAPID 공개 키(base64url)를 subscribe 가 받는 바이트로. */
function keyBytes(base64url: string) {
  const raw = atob(base64url.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (base64url.length % 4)) % 4));
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
}

/** J.K 답의 **굵게** 만 살린다(텍스트로 그리므로 HTML 은 들어가지 않는다). */
const rich = (text: string) => text.split(/\*\*(.+?)\*\*/g).map((part, i) => (i % 2 ? <strong key={i}>{part}</strong> : part));

const JOB_STATE: Record<string, string> = { running: "진행 중", waiting: "승인 대기", stopped: "멈춤", failed: "실패", done: "끝" };

/** 코드 작업 진행 카드: 단계 칩 + 한 줄 상태 + PR 링크. */
function JobCard({ job }: { job: CodeJob }) {
  const at = jobStep(job.stage);
  return (
    <div className={`jk-job is-${job.state}`}>
      <p><b>{job.name}</b> · {job.title}</p>
      <ol aria-label="단계">
        {JOB_STEPS.map((label, i) => (
          <li key={label} className={i < at ? "is-done" : i === at ? "is-now" : ""} aria-current={i === at ? "step" : undefined}>{label}</li>
        ))}
      </ol>
      <small>
        {JOB_STATE[job.state] ?? job.state}{job.round ? ` · 수정 ${job.round}회` : ""} · {job.note}
        {job.pr && <> · <a href={job.pr} target="_blank" rel="noreferrer">PR 보기</a></>}
      </small>
    </div>
  );
}

const time = (iso: string) => new Date(iso).toLocaleTimeString("ko-KR", { hour: "2-digit", minute: "2-digit", timeZone: "Asia/Seoul" });

export default function JkChat() {
  const [chat, setChat] = useState<Chat | null>(null);
  const [error, setError] = useState("");
  const [text, setText] = useState("");
  const [outgoing, setOutgoing] = useState<Outgoing[]>([]);
  const [busy, setBusy] = useState("");
  const [flash, setFlash] = useState("");
  // off: 켤 수 있음, on: 이 기기 구독됨, null: 지원 안 함(아이폰은 홈 화면에 추가한 앱에서만) 또는 확인 전.
  const [pushState, setPushState] = useState<"off" | "on" | null>(null);
  const pushKey = useRef<string | null>(null);
  const bottom = useRef<HTMLDivElement>(null);
  // gen: 쓰기(send/decide)가 올려 그 전에 시작한 GET 응답을 무효로 한다. 폴링 순번으로는 쓰지 않는다.
  const gen = useRef(0);
  const writing = useRef(0);
  const inflight = useRef(0);
  const nextKey = useRef(0);

  const load = useCallback(async () => {
    const mine = gen.current;
    inflight.current++;
    try {
      const data = await api<Chat>("/api/admin/jkos/chat");
      if (mine !== gen.current || writing.current) return;
      const ids = new Set(data.commands.map((c) => c.id));
      // 보일 작업은 받을 때 고른다(렌더 중 Date.now 금지).
      setChat({ ...data, jobs: visibleJobs(data.jobs ?? [], Date.now() / 1000) });
      setOutgoing((list) => list.filter((o) => !o.id || !ids.has(o.id)));
      setError("");
    } catch (e) {
      if (mine !== gen.current || writing.current) return;
      setError(e instanceof Error ? e.message : "불러오지 못했습니다.");
    } finally {
      inflight.current--;
    }
  }, []);

  /** 폴링 틱: 이전 GET이 아직 진행 중이거나 쓰기 중이면 건너뛴다(느린 GET이 계속 버려지지 않게). */
  const poll = useCallback(() => {
    if (!inflight.current && !writing.current) void load();
  }, [load]);

  /** 쓰기 동안 진행 중인 GET 응답을 무효로 하고, 마지막 쓰기가 끝날 때만(겹친 쓰기의 중간 GET이 최신을 덮지 않게) 건너뛰지 않고 새로 불러온다. */
  async function write<T>(fn: () => Promise<T>) {
    writing.current++;
    gen.current++;
    try {
      return await fn();
    } finally {
      if (--writing.current === 0) void load();
    }
  }

  // 화면이 보일 때만 5초마다 갱신한다.
  useEffect(() => {
    let timer: number | undefined;
    const sync = () => {
      window.clearInterval(timer);
      if (document.visibilityState !== "visible") return;
      poll();
      timer = window.setInterval(poll, POLL_MS);
    };
    sync();
    document.addEventListener("visibilitychange", sync);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", sync);
    };
  }, [poll]);

  // 알림 상태 확인. 이미 구독된 기기는 서버에 다시 알려 둔다(서버에서 지워졌어도 복구).
  useEffect(() => {
    if (!("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window)) return;
    let alive = true;
    (async () => {
      const { publicKey } = await api<{ publicKey: string | null }>("/api/admin/jkos/push");
      if (!publicKey || !alive) return;
      pushKey.current = publicKey;
      const reg = await navigator.serviceWorker.getRegistration(SW_SCOPE);
      const sub = await reg?.pushManager.getSubscription();
      if (sub && Notification.permission === "granted") {
        await api("/api/admin/jkos/push", "POST", sub.toJSON());
        if (alive) setPushState("on");
      } else if (alive) setPushState("off");
    })().catch(() => {});
    return () => {
      alive = false;
    };
  }, []);

  async function enablePush() {
    try {
      // 권한 요청은 탭 직후에 해야 한다(사파리는 그 전에 await 가 끼면 막는다).
      if ((await Notification.requestPermission()) !== "granted") throw new Error("알림이 거부됐어요. 기기 설정에서 허용해 주세요.");
      const reg = await navigator.serviceWorker.register("/admin/sw.js", { scope: SW_SCOPE });
      await navigator.serviceWorker.ready;
      const sub = (await reg.pushManager.getSubscription()) ?? (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(pushKey.current!) }));
      await api("/api/admin/jkos/push", "POST", sub.toJSON());
      setPushState("on");
      setFlash("알림을 켰어요. 승인 요청과 J.K 답이 이 기기로 와요.");
    } catch (e) {
      setFlash(e instanceof Error ? e.message : "알림을 켜지 못했어요.");
    }
  }

  async function testPush() {
    try {
      const { sent } = await api<{ sent: number }>("/api/admin/jkos/push/test", "POST", {});
      setFlash(sent ? `${sent}대 기기로 보냈어요. 앱을 닫아 두면 잠시 뒤 알림이 와요.` : "보낼 기기가 없어요. 알림을 다시 켜 주세요.");
    } catch (e) {
      setFlash(e instanceof Error ? e.message : "보내지 못했어요.");
    }
  }

  const items = timeline(chat?.commands ?? [], chat?.feed ?? []);
  const count = items.length + outgoing.length;
  useEffect(() => {
    bottom.current?.scrollIntoView({ block: "end" });
  }, [count]);

  async function send() {
    const value = text.trim();
    if (!value || value.length > 4000) return;
    const key = `o${++nextKey.current}`;
    setOutgoing((list) => [...list, { key, text: value, created_at: new Date().toISOString() }]);
    setText("");
    try {
      await write(async () => {
        const { id } = await api<{ id: string }>("/api/admin/jkos/chat", "POST", { text: value });
        setOutgoing((list) => list.map((o) => (o.key === key ? { ...o, id } : o)));
      });
    } catch {
      setOutgoing((list) => list.map((o) => (o.key === key ? { ...o, failed: true } : o)));
    }
  }

  async function decide(approval: Approval, approve: boolean) {
    setBusy(approval.id);
    try {
      await write(() => api(`/api/admin/jkos/approvals/${approval.id}/decide`, "POST", { approve }));
      setFlash(`${approve ? "승인했어요" : "거절했어요"} · ${approval.summary}`);
    } catch (e) {
      setFlash(e instanceof ApiError && e.status === 409 ? `이미 처리됨 · ${approval.summary}` : e instanceof Error ? e.message : "처리하지 못했습니다.");
    } finally {
      setBusy("");
    }
  }

  return (
    <div className="jk-chat">
      <div className="rd-hub-bar">
        <h1>J.K</h1>
        {pushState === "off" && (
          <button type="button" className="rd-btn" onClick={() => void enablePush()}>
            <FiBell aria-hidden="true" /> 알림 켜기
          </button>
        )}
        {pushState === "on" && (
          <button type="button" className="rd-btn" onClick={() => void testPush()}>
            <FiBell aria-hidden="true" /> 알림 테스트
          </button>
        )}
      </div>
      {chat?.jobs?.map((j) => <JobCard key={j.id} job={j} />)}
      {(chat?.approvals.length || flash) ? (
        <div className="jk-approvals">
          {flash && <p className="jk-flash" role="status">{flash}</p>}
          {chat?.approvals.map((a) => (
            <div key={a.id} className="jk-approval">
              <p><b>확인 필요</b> · {a.summary}</p>
              <div>
                <button type="button" className="rd-btn is-primary" disabled={busy === a.id} onClick={() => decide(a, true)}>승인</button>
                <button type="button" className="rd-btn" disabled={busy === a.id} onClick={() => decide(a, false)}>거절</button>
              </div>
            </div>
          ))}
        </div>
      ) : null}
      <div className="jk-log" aria-live="polite">
        {error && <p className="rd-error">{error}</p>}
        {chat && !count && <p className="rd-empty">J.K에게 할 일을 말해 보세요. 맥의 JKOS가 처리해요.</p>}
        {items.map((item) => (
          <div key={item.key} className={`jk-msg ${item.kind === "me" ? "is-me" : "is-jk"} ${item.kind === "reply" && item.status === "failed" ? "is-failed" : ""}`}>
            <p>{item.kind === "me" ? item.text : rich(item.text)}</p>
            <small>
              {item.kind === "me" ? `${STATUS[item.status] ?? item.status} · ${time(item.at)}` : item.kind === "feed" ? `알림 · ${time(item.at)}` : `J.K · ${time(item.at)}`}
            </small>
          </div>
        ))}
        {outgoing.map((o) => (
          <div key={o.key} className="jk-msg is-me">
            <p>{o.text}</p>
            <small>{o.failed ? "전송 실패" : "보내는 중"} · {time(o.created_at)}</small>
          </div>
        ))}
        <div ref={bottom} />
      </div>
      <form
        className="jk-input"
        onSubmit={(e) => {
          e.preventDefault();
          void send();
        }}
      >
        <textarea
          rows={1}
          maxLength={4000}
          value={text}
          placeholder="J.K에게 말하기"
          aria-label="J.K에게 보낼 메시지"
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              void send();
            }
          }}
        />
        {/* 누를 때 입력칸 포커스를 뺏지 않는다: 키보드가 닫히며 하단 탭이 다시 나타나 버튼이 밀리는 걸 막는다. */}
        <button type="submit" className="rd-btn is-primary" disabled={!text.trim()} aria-label="보내기" onMouseDown={(e) => e.preventDefault()}>
          <FiSend aria-hidden="true" />
        </button>
      </form>
    </div>
  );
}
