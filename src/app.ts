import cors from '@fastify/cors';
import env from '@fastify/env';
import Fastify from 'fastify';
import { envSchema } from './config/env.js';
import { registerErrorHandler } from './plugins/error-handler.js';
import { ApiSuccessResponse } from './shared/http/api-response.js';

export async function buildApp() {
  const app = Fastify({ logger: true });

  // Plugins
  await app.register(env, {
    confKey: 'config',
    schema: envSchema,
    dotenv: true,
  });

  await app.register(cors, {
    origin: app.config.CORS_ORIGIN,
    credentials: true,
  });

  registerErrorHandler(app);

  // Routes
  app.get('/', async () => ({ message: 'Task Flow is running NICE!' }));
  app.get('/health', async (): Promise<ApiSuccessResponse<{ status: string }>> => {
    return { success: true, data: { status: 'ok' } };
  });

  return app;
}
