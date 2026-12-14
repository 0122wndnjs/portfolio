/** J.K 탭 첨부: 서버·화면이 같이 쓰는 규칙. */
export type JkFile = { id: string; name: string; mime: string };

/** 받는 종류. 영상은 폰에서 장면 사진(JPEG)으로 바꿔 올린다. HTML·SVG 는 받지 않는다(같은 출처에서 열리면 위험). */
export const FILE_MIMES = ["image/jpeg", "image/png", "image/webp", "image/gif", "application/pdf", "text/plain", "text/markdown", "text/csv", "application/json"];
/** 한 파일 상한: 요청 본문 4.5MB 안에 base64(×4/3)로 들어가게. */
export const MAX_FILE_BYTES = 3 * 1024 * 1024;
export const MAX_FILES = 8;
export const FILE_TTL_DAYS = 14;
export const FILE_ID = /^[a-f0-9]{32}$/;

/** 파일 이름: 경로·제어 문자를 빼고 120자(코드 포인트)까지. 깨진 유니코드는 고쳐 둔다(내려받기 헤더 인코딩이 실패하지 않게). */
export const cleanName = (name: string) =>
  Array.from(name.toWellFormed().replace(/[/\\\u0000-\u001f\u007f]/g, "_").trim()).slice(0, 120).join("") || "file";

/** 명령 행의 files(JSON 글)를 안전하게 읽는다. */
export function parseFiles(raw: unknown): JkFile[] {
  try {
    const list = typeof raw === "string" ? JSON.parse(raw) : raw;
    return Array.isArray(list)
      ? list.filter((f) => f && typeof f.id === "string" && typeof f.name === "string" && typeof f.mime === "string").map((f) => ({ id: f.id, name: f.name, mime: f.mime }))
      : [];
  } catch {
    return [];
  }
}
