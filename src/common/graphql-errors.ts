import { HttpStatus } from '@nestjs/common';
import { GraphQLFormattedError } from 'graphql';

/** GraphQL error codes for the HTTP statuses the resolvers throw. */
const CODES: Record<number, string> = {
  [HttpStatus.NOT_FOUND]: 'NOT_FOUND',
};

/**
 * `@nestjs/apollo` labels every `HttpException` it has no code for, 404
 * included, as `INTERNAL_SERVER_ERROR`. A missing account is the client's
 * mistake, not a server failure, so it gets a code clients can act on.
 */
export function formatError(
  error: GraphQLFormattedError,
): GraphQLFormattedError {
  const { status } = error.extensions ?? {};
  const code = typeof status === 'number' ? CODES[status] : undefined;
  return code ? { ...error, extensions: { ...error.extensions, code } } : error;
}
