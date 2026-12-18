// Points git at the hooks of this repository. Runs on `npm install`.
// Does nothing where there is no repository to configure, as in a Docker build.
import { existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';

if (!existsSync('.git')) process.exit(0);

const configured = spawnSync('git', ['config', 'core.hooksPath', '.githooks'], {
  stdio: 'ignore',
});

if (configured.error) {
  console.warn(
    `Could not install the git hooks (${configured.error.message}); the pre-commit check does not run locally.`,
  );
}
