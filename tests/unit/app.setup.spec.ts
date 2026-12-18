import { afterEach, beforeEach, describe, expect, it } from '@jest/globals';
import { corsOrigins } from '../../src/app.setup.js';

describe('corsOrigins', () => {
  const original = process.env.CORS_ORIGIN;

  beforeEach(() => {
    delete process.env.CORS_ORIGIN;
  });

  afterEach(() => {
    if (original === undefined) delete process.env.CORS_ORIGIN;
    else process.env.CORS_ORIGIN = original;
  });

  it('allows the frontend dev server and nothing else when nothing is configured', () => {
    expect(corsOrigins()).toEqual(['http://localhost:3000']);
  });

  it('reads a comma-separated list, ignoring surrounding space and empty items', () => {
    process.env.CORS_ORIGIN =
      'https://wallet.example.com, https://admin.example.com ,';

    expect(corsOrigins()).toEqual([
      'https://wallet.example.com',
      'https://admin.example.com',
    ]);
  });

  it('allows no origin at all when set to an empty string', () => {
    process.env.CORS_ORIGIN = '';

    expect(corsOrigins()).toEqual([]);
  });
});
