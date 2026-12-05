import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { Readable } from 'node:stream';
import { DatabaseSync } from 'node:sqlite';
import worker from './worker/index.js';

const db = new DatabaseSync(new URL('./local-bookings.sqlite', import.meta.url));
const schema = readFileSync(new URL('./drizzle/0000_bookings.sql', import.meta.url), 'utf8');
if (!db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'bookings'").get()) {
  db.exec(schema);
}

db.exec(readFileSync(new URL('./drizzle/0001_paula_bookings.sql', import.meta.url), 'utf8'));
db.exec(readFileSync(new URL('./drizzle/0002_booking_notices.sql', import.meta.url), 'utf8'));
if (!db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'monthly_booking_notices'").get()) {
  db.exec(readFileSync(new URL('./drizzle/0003_monthly_notices.sql', import.meta.url), 'utf8'));
}

for (const table of ['bookings', 'paula_bookings']) {
  if (!db.prepare(`PRAGMA table_info(${table})`).all().some(column => column.name === 'phone')) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN phone TEXT`);
  }
}

const env = {
  EMILLY_WHATSAPP: process.env.EMILLY_WHATSAPP,
  PAULA_WHATSAPP: process.env.PAULA_WHATSAPP,
  PAULA_ADMIN_PASSWORD: process.env.PAULA_ADMIN_PASSWORD || 'paula-local',
  EMILLY_ADMIN_PASSWORD: process.env.EMILLY_ADMIN_PASSWORD || 'agenda-local',
  DB: {
    prepare(sql) {
      return {
        bind(...args) {
          const statement = db.prepare(sql);
          return {
            all: () => ({ results: statement.all(...args) }),
            run: () => ({ meta: statement.run(...args) }),
          };
        },
      };
    },
  },
};

const origin = 'http://127.0.0.1:3000';
createServer(async (incoming, outgoing) => {
  try {
    const options = { method: incoming.method, headers: incoming.headers };
    if (incoming.method !== 'GET' && incoming.method !== 'HEAD') {
      options.body = Readable.toWeb(incoming);
      options.duplex = 'half';
    }
    const response = await worker.fetch(new Request(new URL(incoming.url, origin), options), env);
    outgoing.writeHead(response.status, Object.fromEntries(response.headers));
    outgoing.end(Buffer.from(await response.arrayBuffer()));
  } catch (error) {
    console.error(error);
    outgoing.writeHead(500).end('Erro no servidor local');
  }
}).listen(3000, '127.0.0.1', () => console.log(`Agenda disponível em ${origin}`));
