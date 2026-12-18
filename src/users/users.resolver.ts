import { Args, Parent, Query, ResolveField, Resolver } from '@nestjs/graphql';
import type {
  Account as AccountRow,
  User as UserRow,
} from '../generated/prisma/client.js';
import { Loaders } from '../common/loaders.decorator.js';
import { Account, User } from '../models/models.js';
import type { RequestLoaders } from './loaders.js';
import { UserService } from './user.service.js';

@Resolver(() => User)
export class UsersResolver {
  constructor(private readonly userService: UserService) {}

  @Query(() => [User], { description: 'Every user, each with their accounts.' })
  users(): Promise<UserRow[]> {
    return this.userService.getUsers();
  }

  @Query(() => User, {
    nullable: true,
    description: 'The user with that name, or null when there is none.',
  })
  user(@Args('name') name: string): Promise<UserRow | null> {
    return this.userService.getUser(name);
  }

  /** Batched per request: all users of the request with one query. */
  @ResolveField(() => [Account])
  accounts(
    @Parent() user: UserRow,
    @Loaders() loaders: RequestLoaders,
  ): Promise<AccountRow[]> {
    return loaders.accountsByUser.load(user.id);
  }
}
