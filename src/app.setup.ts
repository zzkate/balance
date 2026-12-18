import { type INestApplication } from '@nestjs/common';
import { buildValidationPipe } from './common/validation.pipe.js';

/**
 * The origins a browser may call the API from, as a comma-separated list in
 * `CORS_ORIGIN`. Unset, only the frontend dev server of the shared local
 * setup is allowed; an empty value allows none.
 */
export function corsOrigins(): string[] {
  const configured = process.env.CORS_ORIGIN;
  if (configured === undefined) return ['http://localhost:3000'];
  return configured
    .split(',')
    .map((origin) => origin.trim())
    .filter((origin) => origin.length > 0);
}

/**
 * Whether clients may introspect the schema. The explorer at `/graphql`
 * needs it to show the schema's documentation. Apollo turns introspection off
 * when `NODE_ENV` is `production`; `INTROSPECTION` overrides that either way.
 */
export function introspectionEnabled(): boolean {
  const setting = process.env.INTROSPECTION;
  if (setting !== undefined) return setting === 'true';
  return process.env.NODE_ENV !== 'production';
}

/** Everything the HTTP app needs on top of its module; tests boot the same. */
export function configureApp(app: INestApplication): void {
  app.setGlobalPrefix('api');
  app.enableCors({ origin: corsOrigins(), methods: ['GET', 'POST'] });
  app.useGlobalPipes(buildValidationPipe());
}
