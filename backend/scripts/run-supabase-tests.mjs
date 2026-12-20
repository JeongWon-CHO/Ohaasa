// supabase/tests/*.test.mjs를 backend에 설치된 PGlite로 돌린다(운영 DB에는 접속하지 않는다).
// supabase/에는 package.json이 없어 테스트 파일이 PGlite를 직접 찾지 못하므로 경로를 환경변수로 넘긴다.
import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const testsDir = fileURLToPath(new URL('../../supabase/tests/', import.meta.url));
const files = readdirSync(testsDir).filter((f) => f.endsWith('.test.mjs')).map((f) => testsDir + f);
const env = {
  ...process.env,
  PGLITE_MODULE: process.env.PGLITE_MODULE ?? fileURLToPath(import.meta.resolve('@electric-sql/pglite')),
  PGLITE_PGCRYPTO: process.env.PGLITE_PGCRYPTO ?? fileURLToPath(import.meta.resolve('@electric-sql/pglite/contrib/pgcrypto')),
};
const result = spawnSync(process.execPath, ['--test', ...files], { stdio: 'inherit', env });
process.exit(result.status ?? 1);
