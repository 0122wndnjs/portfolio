-- J.K 탭 첨부(사진·PDF·글 파일, 영상은 폰에서 장면 사진으로 바꿔 올린다). 맥이 받아 J.K·코드 작업에 넘긴다. 14일 뒤 지운다.
BEGIN;

CREATE TABLE IF NOT EXISTS jkos_files (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  mime TEXT NOT NULL,
  size INTEGER NOT NULL,
  data TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS jkos_files_created_idx ON jkos_files(created_at);

-- 명령에 붙은 첨부 목록 [{id,name,mime}]
ALTER TABLE jkos_commands ADD COLUMN IF NOT EXISTS files TEXT NOT NULL DEFAULT '[]';

ALTER TABLE jkos_files ENABLE ROW LEVEL SECURITY;

COMMIT;
