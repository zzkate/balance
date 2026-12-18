import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest,
} from '@jest/globals';
import ShuffledSequencer from '../../setup/shuffled-sequencer.mjs';

const suites = [
  'a.spec.ts',
  'b.spec.ts',
  'c.spec.ts',
  'd.spec.ts',
  'e.spec.ts',
  'f.spec.ts',
].map((path) => ({ path }));

describe('ShuffledSequencer', () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    jest.spyOn(process.stderr, 'write').mockReturnValue(true);
  });

  afterEach(() => {
    jest.restoreAllMocks();
    process.env = { ...originalEnv };
  });

  /** The file order the sequencer produces for the given seed. */
  const order = (seed: string) => {
    process.env.JEST_SHUFFLE_SEED = seed;
    return new ShuffledSequencer()
      .sort(suites)
      .map((suite) => suite.path)
      .join(' ');
  };

  it('keeps the alphabetical order when shuffling is off', () => {
    process.env.JEST_SHUFFLE = '0';

    expect(
      new ShuffledSequencer().sort(suites).map((suite) => suite.path),
    ).toEqual(suites.map((suite) => suite.path));
    expect(process.stderr.write).not.toHaveBeenCalled();
  });

  it('gives the same order for the same seed', () => {
    process.env.JEST_SHUFFLE_SEED = '42';

    expect(order('42')).toBe(order('42'));
  });

  it('gives other orders for other seeds', () => {
    const orders = new Set(
      ['1', '2', '3', '4', '5', '6', '7', '8'].map((seed) => order(seed)),
    );

    expect(orders.size).toBeGreaterThan(1);
  });

  it('keeps every file, each exactly once', () => {
    process.env.JEST_SHUFFLE_SEED = '123';

    const sorted = new ShuffledSequencer().sort(suites);

    expect([...sorted].map((suite) => suite.path).sort()).toEqual(
      suites.map((suite) => suite.path).sort(),
    );
    expect(sorted).toHaveLength(suites.length);
  });

  it('does not change the list it was given', () => {
    process.env.JEST_SHUFFLE_SEED = '123';
    const input = suites.map((suite) => ({ ...suite }));

    new ShuffledSequencer().sort(input);

    expect(input).toEqual(suites);
  });

  it('tells the seed, so that the order can be replayed', () => {
    process.env.JEST_SHUFFLE_SEED = '42';

    new ShuffledSequencer().sort(suites);

    expect(process.stderr.write).toHaveBeenCalledWith(
      expect.stringContaining('JEST_SHUFFLE_SEED=42'),
    );
  });

  it('refuses a seed that is not a non-negative integer', () => {
    process.env.JEST_SHUFFLE_SEED = 'tomato';

    expect(() => new ShuffledSequencer().sort(suites)).toThrow(
      'JEST_SHUFFLE_SEED',
    );
  });

  it('picks a seed by itself when none is given', () => {
    delete process.env.JEST_SHUFFLE_SEED;
    delete process.env.JEST_SHUFFLE;

    new ShuffledSequencer().sort(suites);

    expect(process.stderr.write).toHaveBeenCalledWith(
      expect.stringMatching(/shuffled with seed \d+/),
    );
  });
});
