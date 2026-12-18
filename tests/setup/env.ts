import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { config } from 'dotenv';

// `.env.test` holds the local settings of the test database; variables that
// are already set, as on CI, win.
const file = resolve(process.cwd(), '.env.test');
if (existsSync(file)) config({ path: file });

// The database every suite that talks to Postgres uses.
process.env.DATABASE_URL ??=
  'postgresql://postgres:postgres@localhost:5432/balance_test';
