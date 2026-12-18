import { Query, Resolver } from '@nestjs/graphql';

@Resolver()
export class AppResolver {
  @Query(() => String, {
    description: 'Answers pong: to see that the API is up.',
  })
  ping(): string {
    return 'pong';
  }
}
