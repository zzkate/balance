import 'dotenv/config';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module.js';
import { configureApp } from './app.setup.js';

async function bootstrap(): Promise<void> {
  const app = await NestFactory.create(AppModule);

  app.enableShutdownHooks();
  configureApp(app);

  // 3000 is taken by the frontend dev server in the shared local setup.
  const port = process.env.PORT ?? 3917;
  // HOST pins the app to one interface: two instances can then share a port on
  // different addresses, which is how to run two replicas without Docker.
  const host = process.env.HOST;
  if (host) await app.listen(port, host);
  else await app.listen(port);

  const base = `http://${host ?? 'localhost'}:${port}`;
  console.log(`🚀 Application running on ${base}`);
  console.log(`🔍 GraphQL endpoint: ${base}/graphql`);
}

void bootstrap();
