import { afterEach, beforeEach, describe, expect, it } from '@jest/globals';
import { corsOrigins, introspectionEnabled } from '../../src/app.setup.js';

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

describe('introspectionEnabled', () => {
  const original = {
    introspection: process.env.INTROSPECTION,
    nodeEnv: process.env.NODE_ENV,
  };

  beforeEach(() => {
    delete process.env.INTROSPECTION;
    delete process.env.NODE_ENV;
  });

  afterEach(() => {
    for (const [key, value] of Object.entries(original)) {
      const name = key === 'introspection' ? 'INTROSPECTION' : 'NODE_ENV';
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });

  it('is off in production, where Apollo turns it off by default', () => {
    process.env.NODE_ENV = 'production';

    expect(introspectionEnabled()).toBe(false);
  });

  it('is on outside production', () => {
    process.env.NODE_ENV = 'development';

    expect(introspectionEnabled()).toBe(true);
  });

  it('INTROSPECTION=true turns it on in production, for the explorer at /graphql', () => {
    process.env.NODE_ENV = 'production';
    process.env.INTROSPECTION = 'true';

    expect(introspectionEnabled()).toBe(true);
  });

  it('INTROSPECTION=false turns it off outside production', () => {
    process.env.NODE_ENV = 'development';
    process.env.INTROSPECTION = 'false';

    expect(introspectionEnabled()).toBe(false);
  });
});
