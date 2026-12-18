import { createParamDecorator, ExecutionContext } from '@nestjs/common';
import { GqlExecutionContext } from '@nestjs/graphql';
import type { RequestLoaders } from '../users/loaders.js';

/** Injects the batch loaders of the current GraphQL request. */
export const Loaders = createParamDecorator(
  (_data: unknown, context: ExecutionContext): RequestLoaders => {
    const { loaders } = GqlExecutionContext.create(context).getContext<{
      loaders: RequestLoaders;
    }>();
    return loaders;
  },
);
