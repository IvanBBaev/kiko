#!/bin/sh
# Run only against a fresh Compose project. The real .env and volume stay out.
set -eu
cd "$(dirname "$0")/.."
project="kiko-smoke-$(node -p 'crypto.randomUUID()')"

compose() {
  docker compose --env-file /dev/null -p "$project" -f docker-compose.yml -f docker-compose.smoke.yml "$@"
}

trap 'compose down --volumes' EXIT
compose up --build --wait --wait-timeout 90
compose exec -T --user node kiko node --input-type=module <<'JS'
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import Database from 'better-sqlite3';

assert.match(readFileSync('/proc/1/status', 'utf8'), /^Uid:\s+[1-9]\d*\s/m);
const response = await fetch('http://127.0.0.1:3000/health');
assert.equal(response.status, 200);
assert.deepEqual(await response.json(), { status: 'ok' });
const db = new Database('/app/data/kiko.db', { fileMustExist: true });
assert.ok(db.prepare('SELECT count(*) FROM __drizzle_migrations').pluck().get() >= 2);
db.exec("INSERT INTO posts (kind, body, item_ids, model, created_at) VALUES ('site','smokeprobe','[]','fixture','2026-01-01')");
db.close();
JS

# Replacing the container rules out data surviving only on its writable layer.
compose up --no-build --force-recreate --wait --wait-timeout 90
compose exec -T --user node kiko node --input-type=module <<'JS'
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';

const db = new Database('/app/data/kiko.db', { readonly: true });
assert.equal(db.prepare("SELECT count(*) FROM posts_fts WHERE posts_fts MATCH 'smokeprobe'").pluck().get(), 1);
db.close();
console.log('Compose smoke passed: health, non-root process, migrations, persistent volume and search.');
JS
