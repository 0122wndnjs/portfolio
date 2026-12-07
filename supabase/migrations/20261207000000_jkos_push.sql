-- 관리자 모바일(PWA) 웹 푸시 구독. 기기(브라우저)마다 한 줄.
BEGIN;

CREATE TABLE IF NOT EXISTS jkos_push_subs (
  endpoint TEXT PRIMARY KEY,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  created_at TEXT NOT NULL
);

ALTER TABLE jkos_push_subs ENABLE ROW LEVEL SECURITY;

COMMIT;
