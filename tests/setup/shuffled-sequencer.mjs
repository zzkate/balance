/**
 * Test sequencer that shuffles the order of the test files.
 *
 * Every suite is written to stand on its own: its own fakes or its own data,
 * created and removed by itself. A random order turns a hidden dependency
 * between suites, a suite that only passes because another one ran first,
 * into a failure that shows up sooner or later.
 *
 * The order comes from a seed, printed at the start of the run, so that a
 * failing order can be replayed:
 *
 *   JEST_SHUFFLE_SEED=1734567890 npm run test:all
 *
 * JEST_SHUFFLE_SEED fixes the order in advance and JEST_SHUFFLE=0 restores
 * the alphabetical one.
 *
 * Jest loads this file itself, before any transformer: plain JavaScript only.
 */

import TestSequencer from '@jest/test-sequencer';

/** @typedef {{ path: string }} Suite */

// A TestSequencer is more than its sort(): Jest also asks it to shard the
// files and to cache the results of a run. Inheriting the base class gives
// those methods their proper behaviour.
export default class ShuffledSequencer extends TestSequencer {
  /**
   * Puts the test files in the order they will run in.
   * @template {{ path: string }} T
   * @param {T[]} tests
   * @returns {T[]}
   */
  sort(tests) {
    const shuffled = [...tests];
    const seed = seedOf();
    if (seed === null)
      return shuffled.sort((a, b) => a.path.localeCompare(b.path));

    const next = mulberry32(seed);
    for (let index = shuffled.length - 1; index > 0; index -= 1) {
      const other = Math.floor(next() * (index + 1));
      [shuffled[index], shuffled[other]] = [shuffled[other], shuffled[index]];
    }

    process.stderr.write(
      `Test files are shuffled with seed ${seed}. To replay this order: JEST_SHUFFLE_SEED=${seed}\n`,
    );
    return shuffled;
  }
}

/** The seed to use, or null for the alphabetical order. */
function seedOf() {
  if (process.env.JEST_SHUFFLE === '0') return null;

  const given = process.env.JEST_SHUFFLE_SEED;
  if (given !== undefined && given !== '') {
    const seed = Number(given);
    if (!Number.isInteger(seed) || seed < 0) {
      throw new Error(
        `JEST_SHUFFLE_SEED must be a non-negative integer, not "${given}"`,
      );
    }
    return seed;
  }
  return Math.floor(Math.random() * 2 ** 31);
}

/** A small deterministic generator: the same seed gives the same sequence. */
function mulberry32(seed) {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let value = Math.imul(state ^ (state >>> 15), 1 | state);
    value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value;
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}
