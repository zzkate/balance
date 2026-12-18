/**
 * Puts the test files in a seeded random order; see the module for the
 * environment variables. The class extends Jest's own `TestSequencer`, so it
 * also shards and caches results the way Jest expects; these are the members
 * Jest calls. They are declared here rather than inherited, because TypeScript
 * types this CommonJS package's default export as its namespace.
 */
export default class ShuffledSequencer {
  /** Puts the test files in the order they will run in. */
  sort<T extends { path: string }>(tests: T[]): T[];
  /** Jest's sharding, for `--shard`: applied before the sort. */
  shard<T extends { path: string; context: { config: { rootDir: string } } }>(
    tests: T[],
    options: { shardIndex: number; shardCount: number },
  ): T[];
  /** Jest's caching of a run's results, called after every run. */
  cacheResults(
    tests: ReadonlyArray<{ path: string }>,
    results: { testResults: readonly unknown[] },
  ): void;
}
