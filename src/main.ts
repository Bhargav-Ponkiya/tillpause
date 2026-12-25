import { readConfig } from './config.ts';
import { Db } from './db.ts';
import { Desk, STUCK_MINUTES } from './desk.ts';
import { createApp } from './server.ts';

const config = readConfig(process.env);
const db = new Db(config.databaseUrl);
await db.migrate();
const desk = new Desk(db, config);
const server = createApp(desk, config).listen(config.port, () => {
  console.log(
    `Tillpause is ready at ${config.publicUrl} (model: ${config.model.provider}, PulseBoard: ${config.pulseboard ? 'on' : 'off'})`,
  );
});

let busy = false;
const timer = setInterval(() => {
  if (busy) return;
  busy = true;
  desk
    .wakeRuns()
    .then(async () => {
      // After an outage, n8n first gets time to continue its own runs.
      if (process.uptime() > STUCK_MINUTES * 60) await desk.failStuckRuns();
    })
    .catch((error: Error) => console.error(`Housekeeping failed: ${error.message}`))
    .finally(() => (busy = false));
}, 5_000);

for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.once(signal, () => {
    clearInterval(timer);
    server.close(() => void db.close().then(() => process.exit(0)));
    server.closeIdleConnections();
  });
}
