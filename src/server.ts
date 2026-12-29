import { buildApp } from './app.js';

const app = await buildApp();

let isShuttingDown = false;

async function shutdown(signal: string) {
  if (isShuttingDown) return;
  isShuttingDown = true;

  app.log.info(`${signal} received, shutting down`);

  const forceExit = setTimeout(() => {
    app.log.error('Shutdown took too long, forcing exit');
    process.exit(1);
  }, 10_000);
  forceExit.unref();

  try {
    await app.close();
    // await prisma.$disconnect();
    app.log.info('Shutdown complete');
    process.exit(0);
  } catch (err) {
    app.log.error(err);
    process.exit(1);
  }
}

process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));

try {
  await app.listen({ port: app.config.PORT, host: app.config.HOST });
} catch (err) {
  app.log.error(err);
  process.exit(1);
}
