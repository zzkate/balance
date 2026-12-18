import { ApolloServerPluginLandingPageLocalDefault } from '@apollo/server/plugin/landingPage/default';
import { ApolloDriver, ApolloDriverConfig } from '@nestjs/apollo';
import { Module } from '@nestjs/common';
import { GraphQLModule } from '@nestjs/graphql';
import { AppResolver } from './app.resolver.js';
import { formatError } from './common/graphql-errors.js';
import { introspectionEnabled } from './app.setup.js';
import { HealthController } from './health/health.controller.js';
import { MutationsResolver } from './mutations/mutations.resolver.js';
import { PrismaModule } from './prisma/prisma.module.js';
import { PrismaService } from './prisma/prisma.service.js';
import { AccountsResolver } from './users/accounts.resolver.js';
import { createLoaders } from './users/loaders.js';
import { UserService } from './users/user.service.js';
import { UsersResolver } from './users/users.resolver.js';
import { WalletService } from './wallet/wallet.service.js';

@Module({
  imports: [
    GraphQLModule.forRootAsync<ApolloDriverConfig>({
      driver: ApolloDriver,
      inject: [PrismaService],
      useFactory: (prisma: PrismaService) => ({
        autoSchemaFile: true,
        playground: false,
        plugins: [ApolloServerPluginLandingPageLocalDefault()],
        buildSchemaOptions: { numberScalarMode: 'integer' },
        formatError,
        introspection: introspectionEnabled(),
        // New loaders for every request: that is what batches and caches
        // them for the duration of one operation.
        context: () => ({ loaders: createLoaders(prisma) }),
      }),
    }),
    PrismaModule,
  ],
  controllers: [HealthController],
  providers: [
    AppResolver,
    UsersResolver,
    AccountsResolver,
    UserService,
    MutationsResolver,
    WalletService,
  ],
})
export class AppModule {}
