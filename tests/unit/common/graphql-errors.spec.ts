import { describe, expect, it } from '@jest/globals';
import type { GraphQLFormattedError } from 'graphql';
import { formatError } from '../../../src/common/graphql-errors.js';

describe('formatError', () => {
  const errorWith = (
    extensions: GraphQLFormattedError['extensions'],
  ): GraphQLFormattedError => ({
    message: 'Account 1 not found',
    path: ['deposit'],
    extensions,
  });

  it('turns a 404 into NOT_FOUND', () => {
    const formatted = formatError(
      errorWith({ code: 'INTERNAL_SERVER_ERROR', status: 404 }),
    );

    expect(formatted.extensions).toEqual({ code: 'NOT_FOUND', status: 404 });
  });

  it('leaves errors that carry no status alone', () => {
    const error = errorWith({ code: 'BAD_REQUEST' });

    expect(formatError(error)).toBe(error);
  });

  it('leaves statuses it has no code for alone', () => {
    const error = errorWith({ code: 'INTERNAL_SERVER_ERROR', status: 418 });

    expect(formatError(error)).toBe(error);
  });

  it('handles an error without extensions', () => {
    const error: GraphQLFormattedError = { message: 'x' };

    expect(formatError(error)).toBe(error);
  });
});
