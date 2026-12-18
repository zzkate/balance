/** Puts the test files in a seeded random order; see the module for the environment variables. */
export default class ShuffledSequencer {
  sort<T extends { path: string }>(tests: T[]): T[];
}
