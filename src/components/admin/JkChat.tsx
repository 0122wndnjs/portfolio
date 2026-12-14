"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { FiArrowUp, FiBell, FiCheck, FiFileText, FiMic, FiPlus, FiX } from "react-icons/fi";
import { api, ApiError } from "@/components/admin/api";
import { prepare, toBase64 } from "@/components/admin/jk-attach";
import { MAX_FILES, type JkFile } from "@/lib/admin/jkos-files";
import { JOB_STEPS, jobStep, timeline, visibleJobs, type CodeJob, type JkCommand, type JkFeed } from "@/lib/admin/jkos-timeline";

type Approval = { id: string; summary: string; created_at: string };
type Chat = { commands: JkCommand[]; feed: JkFeed[]; approvals: Approval[]; jobs?: CodeJob[] };
type Outgoing = { key: string; id?: string; text: string; files: Pending[]; failed?: boolean; created_at: string };
/** 입력칸에 붙인 첨부: 올리는 중(id 없음) → 올림(id) 또는 실패(error). */
type Pending = { key: string; name: string; mime: string; preview?: string; id?: string; error?: string };

const STATUS: Record<string, string> = { queued: "대기", running: "처리 중", done: "완료", failed: "실패", expired: "만료" };
const POLL_MS = 5000;
const SW_SCOPE = "/admin/";

/** VAPID 공개 키(base64url)를 subscribe 가 받는 바이트로. */
function keyBytes(base64url: string) {
  const raw = atob(base64url.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (base64url.length % 4)) % 4));
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
}

const VOICE_MAX_S = 120;
const SUGGEST = ["오늘 할 일 알려 줘", "이번 주 일정 정리해 줘", "사진 붙여서 고쳐 달라기"];
const LINK = /(https?:\/\/[^\s)]+)/g;

/** J.K 답의 **굵게** 와 http(s) 링크만 살린다(텍스트로 그리므로 HTML 은 들어가지 않는다). */
const rich = (text: string) =>
  text.split(/\*\*(.+?)\*\*/g).map((part, i) =>
    i % 2 ? <strong key={i}>{part}</strong> : part.split(LINK).map((p, j) => (j % 2 ? <a key={`${i}-${j}`} href={p} target="_blank" rel="noreferrer">{p}</a> : p)));

const fileUrl = (id: string) => `/api/admin/jkos/files/${id}`;

/** 메시지에 붙은 첨부: 사진은 썸네일(누르면 원본), 나머지는 파일 칩. */
function Files({ files }: { files: (JkFile | Pending)[] }) {
  if (!files.length) return null;
  return (
    <div className="jk-files">
      {files.map((f) => {
        const src = "preview" in f && f.preview ? f.preview : f.id ? fileUrl(f.id) : "";
        const key = "key" in f ? f.key : f.id;
        if (f.mime.startsWith("image/") && src)
          // 로그인이 필요한 API·blob 주소라 next/image 최적화를 쓰지 않는다.
          // eslint-disable-next-line @next/next/no-img-element
          return <a key={key} href={src} target="_blank" rel="noreferrer"><img src={src} alt={f.name} loading="lazy" /></a>;
        return (
          <a key={key} className="jk-file" href={f.id ? fileUrl(f.id) : undefined} target="_blank" rel="noreferrer">
            <FiFileText aria-hidden="true" /><span>{f.name}</span>
          </a>
        );
      })}
    </div>
  );
}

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
  const [pending, setPending] = useState<Pending[]>([]);
  // 음성 입력: idle → rec(녹음 중) → busy(받아 적는 중) → idle
  const [voice, setVoice] = useState<"idle" | "rec" | "busy">("idle");
  const [secs, setSecs] = useState(0);
  const recorder = useRef<{ rec: MediaRecorder; keep: boolean } | null>(null);
  const voiceLock = useRef(false);
  // 첨부 자리: 변환 중인 것까지 미리 잡아 동시에 여러 번 붙여도 8개를 넘지 않게. preparing 동안엔 보내기를 막는다.
  const slots = useRef(0);
  const [preparing, setPreparing] = useState(0);
  const picker = useRef<HTMLInputElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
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
  // 맥이 받기 전(대기)·처리 중인 내 메시지가 있으면 J.K 가 "생각 중".
  const waiting = outgoing.some((o) => !o.failed) || (chat?.commands ?? []).some((c) => c.status === "queued" || c.status === "running");
  const queuedOnly = !(chat?.commands ?? []).some((c) => c.status === "running");
  useEffect(() => {
    bottom.current?.scrollIntoView({ block: "end" });
  }, [count, waiting]);

  // 입력칸은 글 길이에 맞춰 늘어난다(최대 160px, 그 뒤로는 스크롤).
  useEffect(() => {
    const el = input.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 160)}px`;
  }, [text, voice]);

  /** 고른 파일을 첨부로 바꿔 바로 올린다. 보내기 전에 빼면 서버에 남은 건 14일 뒤 지워진다. */
  async function attach(list: FileList | File[] | null) {
    const files = Array.from(list ?? []);
    if (picker.current) picker.current.value = "";
    for (const file of files) {
      if (slots.current >= MAX_FILES) {
        setFlash(`첨부는 ${MAX_FILES}개까지예요.`);
        break;
      }
      let parts;
      setPreparing((n) => n + 1);
      try {
        parts = await prepare(file);
      } catch (e) {
        setFlash(e instanceof Error ? e.message : "첨부하지 못했어요.");
        continue;
      } finally {
        setPreparing((n) => n - 1);
      }
      for (const p of parts) {
        if (slots.current >= MAX_FILES) {
          setFlash(`첨부는 ${MAX_FILES}개까지예요.`);
          if (p.preview) URL.revokeObjectURL(p.preview);
          continue;
        }
        slots.current++;
        const key = `a${++nextKey.current}`;
        setPending((l) => [...l, { key, name: p.name, mime: p.mime, preview: p.preview }]);
        api<{ id: string }>("/api/admin/jkos/files", "POST", { name: p.name, mime: p.mime, data: p.data })
          .then(({ id }) => setPending((l) => l.map((x) => (x.key === key ? { ...x, id } : x))))
          .catch((e) => setPending((l) => l.map((x) => (x.key === key ? { ...x, error: e instanceof Error ? e.message : "올리지 못했어요." } : x))));
      }
    }
  }

  function unattach(key: string) {
    slots.current = Math.max(0, slots.current - 1);
    setPending((l) => {
      const gone = l.find((x) => x.key === key);
      if (gone?.preview) URL.revokeObjectURL(gone.preview);
      return l.filter((x) => x.key !== key);
    });
  }

  async function startVoice() {
    // 권한 창을 기다리는 동안 두 번 눌러도 녹음은 하나만.
    if (voice !== "idle" || voiceLock.current) return;
    voiceLock.current = true;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const type = ["audio/mp4", "audio/webm;codecs=opus", "audio/webm"].find((t) => MediaRecorder.isTypeSupported(t));
      const rec = new MediaRecorder(stream, type ? { mimeType: type, audioBitsPerSecond: 64_000 } : undefined);
      const chunks: Blob[] = [];
      const self = { rec, keep: true };
      rec.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
      rec.onstop = async () => {
        stream.getTracks().forEach((t) => t.stop());
        recorder.current = null;
        if (!self.keep || !chunks.length) return setVoice("idle");
        setVoice("busy");
        try {
          const blob = new Blob(chunks, { type: rec.mimeType || type || "audio/mp4" });
          const { text: said } = await api<{ text: string }>("/api/admin/jkos/transcribe", "POST", { audio: await toBase64(blob), mime: blob.type });
          if (said) setText((t) => (t.trim() ? `${t.trimEnd()} ${said}` : said));
          else setFlash("말소리를 알아듣지 못했어요. 다시 해 볼까요?");
        } catch (e) {
          setFlash(e instanceof Error ? e.message : "받아 적지 못했어요.");
        } finally {
          setVoice("idle");
          input.current?.focus();
        }
      };
      try {
        rec.start(1000);
      } catch (e) {
        stream.getTracks().forEach((t) => t.stop());
        throw e;
      }
      recorder.current = self;
      setSecs(0);
      setVoice("rec");
    } catch {
      setFlash("마이크를 쓸 수 없어요. 기기 설정에서 마이크를 허용해 주세요.");
    } finally {
      voiceLock.current = false;
    }
  }

  // 화면을 떠나면 녹음을 버리고 마이크를 끈다.
  useEffect(() => () => {
    const r = recorder.current;
    if (r) {
      r.keep = false;
      r.rec.stop();
    }
  }, []);

  /** 녹음 끝: keep=true 면 받아 적고, false 면 버린다. */
  function stopVoice(keep: boolean) {
    const r = recorder.current;
    if (!r) return;
    r.keep = keep;
    r.rec.stop();
  }

  // 녹음 시간 표시, 2분이 되면 자동으로 받아 적는다.
  useEffect(() => {
    if (voice !== "rec") return;
    const t = window.setInterval(() => setSecs((s) => s + 1), 1000);
    return () => window.clearInterval(t);
  }, [voice]);
  useEffect(() => {
    if (voice === "rec" && secs >= VOICE_MAX_S) stopVoice(true);
  }, [voice, secs]);

  // 창 어디에 놓아도 첨부한다. 막지 않으면 브라우저가 놓은 파일을 열어 관리자 화면을 떠난다.
  const [dragging, setDragging] = useState(false);
  const attachRef = useRef(attach);
  useEffect(() => { attachRef.current = attach; });
  useEffect(() => {
    let timer = 0;
    const over = (e: DragEvent) => {
      if (!e.dataTransfer?.types.includes("Files")) return;
      e.preventDefault();
      setDragging(true);
      window.clearTimeout(timer);
      timer = window.setTimeout(() => setDragging(false), 200);
    };
    const drop = (e: DragEvent) => {
      if (!e.dataTransfer?.types.includes("Files")) return;
      e.preventDefault();
      setDragging(false);
      void attachRef.current(e.dataTransfer.files);
    };
    window.addEventListener("dragover", over);
    window.addEventListener("drop", drop);
    return () => { window.removeEventListener("dragover", over); window.removeEventListener("drop", drop); window.clearTimeout(timer); };
  }, []);

  const uploading = pending.some((p) => !p.id && !p.error);
  const broken = pending.some((p) => p.error);
  const canSend = (text.trim() || pending.length) && !preparing && !uploading && !broken && voice === "idle";

  async function send() {
    const value = text.trim();
    if (!canSend || value.length > 4000) return;
    const files = pending;
    const key = `o${++nextKey.current}`;
    setOutgoing((list) => [...list, { key, text: value, files, created_at: new Date().toISOString() }]);
    setText("");
    setPending([]);
    slots.current = 0;
    try {
      await write(async () => {
        const { id } = await api<{ id: string }>("/api/admin/jkos/chat", "POST", { text: value, files: files.map((f) => f.id) });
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
        {chat && !count && (
          <div className="jk-empty">
            <span className="jk-avatar is-big" aria-hidden="true">JK</span>
            <h2>무엇을 도와드릴까요?</h2>
            <p>맥의 JKOS가 처리해요. 사진·영상·파일도 붙일 수 있어요.</p>
            <div className="jk-suggest">
              {SUGGEST.map((s, i) => (
                <button key={s} type="button" onClick={() => {
                  // 마지막 제안은 첨부를 열고 요청 머리말만 채운다.
                  setText(i === SUGGEST.length - 1 ? "이 화면처럼 고쳐 줘: " : s);
                  if (i === SUGGEST.length - 1) picker.current?.click(); else input.current?.focus();
                }}>{s}</button>
              ))}
            </div>
          </div>
        )}
        {items.map((item) =>
          item.kind === "me" ? (
            <div key={item.key} className="jk-msg is-me">
              <Files files={item.files ?? []} />
              {item.text && <p>{item.text}</p>}
              {item.status !== "done" && item.status !== "running" && item.status !== "queued" && <small>{STATUS[item.status] ?? item.status} · {time(item.at)}</small>}
            </div>
          ) : (
            <div key={item.key} className={`jk-msg is-jk ${item.kind === "feed" ? "is-feed" : ""} ${item.kind === "reply" && item.status === "failed" ? "is-failed" : ""}`}>
              <span className="jk-avatar" aria-hidden="true">{item.kind === "feed" ? <FiBell /> : "JK"}</span>
              <div>
                <p>{rich(item.text)}</p>
                <small>{item.kind === "feed" ? "알림" : "J.K"} · {time(item.at)}</small>
              </div>
            </div>
          ),
        )}
        {outgoing.map((o) => (
          <div key={o.key} className="jk-msg is-me">
            <Files files={o.files} />
            {o.text && <p>{o.text}</p>}
            {o.failed && <small className="is-failed">전송 실패 · {time(o.created_at)}</small>}
          </div>
        ))}
        {waiting && (
          <div className="jk-msg is-jk jk-typing" role="status">
            <span className="jk-avatar" aria-hidden="true">JK</span>
            <div><i /><i /><i /><small>{queuedOnly ? "맥이 받기를 기다려요" : "J.K가 처리 중이에요"}</small></div>
          </div>
        )}
        <div ref={bottom} />
      </div>
      <form
        className={`jk-composer ${dragging ? "is-drop" : ""}`}
        onSubmit={(e) => {
          e.preventDefault();
          void send();
        }}
      >
        {dragging && <p className="jk-drop" role="status">놓으면 첨부돼요</p>}
        {(pending.length > 0 || preparing > 0) && (
          <div className="jk-attachments">
            {pending.map((p) => (
              <div key={p.key} className={`jk-att ${p.error ? "is-error" : !p.id ? "is-loading" : ""}`} title={p.error || p.name}>
                {/* eslint-disable-next-line @next/next/no-img-element -- blob 미리보기 */}
                {p.preview ? <img src={p.preview} alt={p.name} /> : <span><FiFileText aria-hidden="true" />{p.name}</span>}
                <button type="button" aria-label={`${p.name} 빼기`} onClick={() => unattach(p.key)}><FiX aria-hidden="true" /></button>
              </div>
            ))}
            {preparing > 0 && <div className="jk-att is-loading" role="status"><span>준비 중</span></div>}
          </div>
        )}
        {voice === "rec" ? (
          <div className="jk-recording" role="status">
            <span className="jk-rec-dot" aria-hidden="true" /> 듣고 있어요 · {Math.floor(secs / 60)}:{String(secs % 60).padStart(2, "0")}
          </div>
        ) : (
          <textarea
            ref={input}
            rows={1}
            maxLength={4000}
            value={text}
            disabled={voice === "busy"}
            placeholder={voice === "busy" ? "받아 적는 중…" : "J.K에게 말하기"}
            aria-label="J.K에게 보낼 메시지"
            onChange={(e) => setText(e.target.value)}
            onPaste={(e) => {
              if (e.clipboardData.files.length) {
                e.preventDefault();
                void attach(e.clipboardData.files);
              }
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                void send();
              }
            }}
          />
        )}
        <div className="jk-tools">
          {voice === "rec" ? (
            <>
              <button type="button" className="jk-icon" aria-label="녹음 버리기" onClick={() => stopVoice(false)}><FiX aria-hidden="true" /></button>
              <button type="button" className="jk-send" aria-label="받아 적기" onClick={() => stopVoice(true)}><FiCheck aria-hidden="true" /></button>
            </>
          ) : (
            <>
              <input ref={picker} type="file" multiple hidden accept="image/*,video/*,.pdf,.txt,.md,.csv,.json" onChange={(e) => void attach(e.target.files)} />
              <button type="button" className="jk-icon" aria-label="사진·영상·파일 첨부" onClick={() => picker.current?.click()}><FiPlus aria-hidden="true" /></button>
              <button type="button" className={`jk-icon ${voice === "busy" ? "is-busy" : ""}`} aria-label="말로 입력" disabled={voice === "busy"} onClick={() => void startVoice()}><FiMic aria-hidden="true" /></button>
              {/* 누를 때 입력칸 포커스를 뺏지 않는다: 키보드가 닫히며 하단 탭이 다시 나타나 버튼이 밀리는 걸 막는다. */}
              <button type="submit" className="jk-send" disabled={!canSend} aria-label={preparing || uploading ? "첨부 올리는 중" : "보내기"} onMouseDown={(e) => e.preventDefault()}>
                <FiArrowUp aria-hidden="true" />
              </button>
            </>
          )}
        </div>
      </form>
    </div>
  );
}
