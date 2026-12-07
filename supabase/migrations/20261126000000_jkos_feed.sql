-- 웹 J.K 탭 알림 피드: 맥 → jkos/notify 로 보낸 알림을 대화에 함께 보여 준다.
BEGIN;

CREATE TABLE IF NOT EXISTS jkos_feed (
  id TEXT PRIMARY KEY,
  text TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS jkos_feed_created_idx ON jkos_feed(created_at DESC);

ALTER TABLE jkos_feed ENABLE ROW LEVEL SECURITY;

COMMIT;
