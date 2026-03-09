import Fastify from 'fastify';

const server = Fastify({ logger: true });

server.get('/health', async () => ({ ok: true }));

const start = async () => {
  try {
    await server.listen({ port: 3001, host: '0.0.0.0' });
  } catch (err) {
    server.log.error(err);
    process.exit(1);
  }
};

start();
