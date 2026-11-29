import { createApp } from './server.mjs';

const host = '127.0.0.1';
const port = Number(process.env.PORT ?? 4173);
if (!Number.isInteger(port) || port < 0 || port > 65_535) throw new Error('PORT must be an integer from 0 to 65535.');

const server = createApp();
server.listen(port, host, () => {
  console.log(`CaseFlow AI is available at http://${host}:${server.address().port}`);
});
