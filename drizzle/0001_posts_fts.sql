CREATE VIRTUAL TABLE IF NOT EXISTS posts_fts USING fts5(title, summary, body, content='posts', content_rowid='id');
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS posts_fts_ai AFTER INSERT ON posts BEGIN
  INSERT INTO posts_fts(rowid, title, summary, body) VALUES (new.id, new.title, new.summary, new.body);
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS posts_fts_ad AFTER DELETE ON posts BEGIN
  INSERT INTO posts_fts(posts_fts, rowid, title, summary, body) VALUES('delete', old.id, old.title, old.summary, old.body);
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS posts_fts_au AFTER UPDATE ON posts BEGIN
  INSERT INTO posts_fts(posts_fts, rowid, title, summary, body) VALUES('delete', old.id, old.title, old.summary, old.body);
  INSERT INTO posts_fts(rowid, title, summary, body) VALUES (new.id, new.title, new.summary, new.body);
END;
--> statement-breakpoint
-- External-content tables need a real index rebuild for posts predating FTS.
INSERT INTO posts_fts(posts_fts) VALUES('rebuild');
