"use client";

import { FILE_MIMES, MAX_FILE_BYTES } from "@/lib/admin/jkos-files";

/** 올릴 준비가 된 첨부 한 개(base64). preview 는 사진 미리보기 주소. */
export type Prepared = { name: string; mime: string; data: string; preview?: string };

const MAX_SIDE = 1600;
const FRAMES = 8;
const EXT: Record<string, string> = { pdf: "application/pdf", txt: "text/plain", md: "text/markdown", csv: "text/csv", json: "application/json" };

export const toBase64 = (blob: Blob) =>
  new Promise<string>((ok, no) => {
    const r = new FileReader();
    r.onload = () => ok(String(r.result).split(",", 2)[1] ?? "");
    r.onerror = () => no(r.error ?? new Error("파일을 읽지 못했어요."));
    r.readAsDataURL(blob);
  });

function jpeg(source: CanvasImageSource, w: number, h: number) {
  const scale = Math.min(1, MAX_SIDE / Math.max(w, h));
  const c = document.createElement("canvas");
  c.width = Math.round(w * scale);
  c.height = Math.round(h * scale);
  c.getContext("2d")!.drawImage(source, 0, 0, c.width, c.height);
  return new Promise<Blob>((ok, no) => c.toBlob((b) => (b ? ok(b) : no(new Error("사진을 만들지 못했어요."))), "image/jpeg", 0.85));
}

/** 이벤트 한 번을 기다린다(멈춰 버리는 영상 대비 시간 제한). */
const once = (el: HTMLMediaElement, ok: string, ms = 8000) =>
  new Promise<void>((resolve, reject) => {
    const t = window.setTimeout(() => reject(new Error("영상을 읽지 못했어요.")), ms);
    el.addEventListener(ok, () => { window.clearTimeout(t); resolve(); }, { once: true });
    el.addEventListener("error", () => { window.clearTimeout(t); reject(new Error("영상을 열지 못했어요.")); }, { once: true });
  });

/** 영상 → 고르게 뽑은 장면 사진(최대 8장). Claude 는 영상을 못 보니 장면으로 넘긴다. */
async function frames(file: File) {
  const url = URL.createObjectURL(file);
  const v = document.createElement("video");
  v.muted = true;
  v.playsInline = true;
  v.preload = "auto";
  try {
    const loaded = once(v, "loadedmetadata");
    v.src = url;
    await loaded;
    // 아이폰은 재생을 한 번 해야 장면을 읽는다(소리 없는 재생은 허용).
    await v.play().catch(() => {});
    v.pause();
    const d = Number.isFinite(v.duration) ? v.duration : 0;
    const n = d < 2 ? 1 : Math.min(FRAMES, Math.ceil(d / 2));
    const out: { blob: Blob; at: number }[] = [];
    for (let i = 0; i < n; i++) {
      const at = n === 1 ? Math.min(0.1, d / 2) : (d * (i + 0.5)) / n;
      const seeked = once(v, "seeked");
      v.currentTime = at;
      await seeked;
      out.push({ blob: await jpeg(v, v.videoWidth, v.videoHeight), at });
    }
    return out;
  } finally {
    v.removeAttribute("src");
    URL.revokeObjectURL(url);
  }
}

const clock = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
const base = (name: string) => name.replace(/\.[^.]+$/, "") || "file";

/** 파일 하나를 올릴 첨부로 바꾼다: 사진은 1600px 로 줄이고, 영상은 장면 사진들로, PDF·글은 그대로(3MB까지). */
export async function prepare(file: File): Promise<Prepared[]> {
  if (file.type.startsWith("video/")) {
    const shots = await frames(file);
    return Promise.all(shots.map(async ({ blob, at }, i) => ({
      name: `${base(file.name)} 장면${i + 1} (${clock(at)}).jpg`, mime: "image/jpeg", data: await toBase64(blob), preview: URL.createObjectURL(blob),
    })));
  }
  if (file.type.startsWith("image/")) {
    const url = URL.createObjectURL(file);
    try {
      const img = new Image();
      img.src = url;
      await img.decode().catch(() => { throw new Error(`${file.name}: 사진을 열지 못했어요.`); });
      // 작고 그대로 읽히는 사진은 원본(스크린샷 글자가 뭉개지지 않게). 나머지(HEIC·큰 사진)는 JPEG 로 줄인다.
      const keep = Math.max(img.naturalWidth, img.naturalHeight) <= MAX_SIDE && file.size <= 1.5 * 1024 * 1024 && FILE_MIMES.includes(file.type);
      const blob = keep ? file : await jpeg(img, img.naturalWidth, img.naturalHeight);
      return [{ name: keep ? file.name : `${base(file.name)}.jpg`, mime: blob.type || "image/jpeg", data: await toBase64(blob), preview: URL.createObjectURL(blob) }];
    } finally {
      URL.revokeObjectURL(url);
    }
  }
  const mime = FILE_MIMES.includes(file.type) ? file.type : EXT[file.name.split(".").pop()?.toLowerCase() ?? ""];
  if (!mime) throw new Error(`${file.name}: 사진·영상·PDF·글 파일만 올릴 수 있어요.`);
  if (file.size > MAX_FILE_BYTES) throw new Error(`${file.name}: 3MB까지 올릴 수 있어요.`);
  return [{ name: file.name, mime, data: await toBase64(file) }];
}
