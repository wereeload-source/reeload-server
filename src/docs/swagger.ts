import type { INestApplication } from '@nestjs/common';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import type { Env } from '../config/env.js';

/** Swagger UI is served here, and its JSON document at /docs-json. */
export const DOCS_PATH = 'docs';

/** Swagger UI needs its own scripts and styles, which the API's strict policy would block. Used on /docs only. */
export const DOCS_CONTENT_SECURITY_POLICY =
  "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'";

/** On outside production; in production only when SWAGGER_ENABLED=true. The API surface should not be public by default. */
export function swaggerEnabled(
  env: Pick<Env, 'NODE_ENV' | 'SWAGGER_ENABLED'>,
): boolean {
  return env.SWAGGER_ENABLED ?? env.NODE_ENV !== 'production';
}

/** Mounts Swagger UI for every route. Routes without a Zod schema still appear, with no body or query fields. */
export function setupSwagger(app: INestApplication): void {
  const config = new DocumentBuilder()
    .setTitle('Reeload API')
    .setDescription(
      'Sign in first with POST /auth/login: it sets httpOnly cookies, and Swagger UI sends them on "Try it out" ' +
        'because it runs on the same origin. Answers are wrapped as { data }; errors are { statusCode, message }.',
    )
    .setVersion('0.0.1')
    .build();
  const document = SwaggerModule.createDocument(app, config);
  SwaggerModule.setup(DOCS_PATH, app, document);
}
