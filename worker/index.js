import salonCover, {portraitCover} from './salon-cover.mjs';

const timeZone = 'America/Sao_Paulo';
const dayFormat = new Intl.DateTimeFormat('sv-SE', {timeZone});
const services = ['Corte', 'Escova', 'Lavagem', 'Hidratação', 'Coloração', 'Selagem com formol', 'Selagem sem formol', 'Sobrancelha', 'Babyliss', 'Cronograma capilar', 'Ozonioterapia', 'Botox'];
const maxServices = 4;
const selagens = ['Selagem com formol', 'Selagem sem formol'];
const bookingStart = "datetime(day || ' ' || hour)";
const bookingEnd = `datetime(${bookingStart}, CASE WHEN hour = '08:30' THEN '+30 minutes' ELSE '+1 hour' END)`;
const overlaps = `${bookingStart} < datetime(?) AND ${bookingEnd} > datetime(?)`;
const today = () => dayFormat.format(new Date());
const lastDay = () => dayFormat.format(new Date(Date.now() + 60 * 86400000));
const shiftDay = (day, offset) => new Date(Date.parse(day + 'T00:00:00Z') + offset * 86400000).toISOString().slice(0, 10);
function validDate(day) {
  if (typeof day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return false;
  const date = new Date(day + 'T12:00:00Z');
  return Number.isFinite(+date) && date.toISOString().slice(0, 10) === day &&
    day >= today() && day <= lastDay();
}
const starts = (day, hour) => Date.parse(day + 'T' + hour + ':00-03:00');
const ends = (day, hour) => hour === '08:30' ? starts(day, '09:00') : starts(day, hour) + 3600000;
const isFutureHour = (day, hour) => typeof hour === 'string' && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(hour) && starts(day, hour) > Date.now();
const lastBookingHour = '20:00';
const scheduleHours = Array.from({length:25}, (_, index) =>
  String(8 + Math.floor(index / 2)).padStart(2, '0') + (index % 2 ? ':30' : ':00'));
const isBookingHour = (day, hour) => isFutureHour(day, hour) && hour >= '08:00' && hour <= lastBookingHour && /:(00|30)$/.test(hour);
const overlapBounds = (day, hour) => [ends(day, hour), starts(day, hour)]
  .map(timestamp => new Date(timestamp - 3 * 3600000).toISOString().slice(0, 19));
async function availability(db, table, day, admin) {
  const first = starts(day, '00:00');
  const firstNearbyDay = new Date(first - 86400000).toISOString().slice(0, 10);
  const lastNearbyDay = new Date(first + 86400000).toISOString().slice(0, 10);
  const {results} = await db.prepare(`SELECT day, hour, service FROM ${table} WHERE day BETWEEN ? AND ? ORDER BY day, hour`)
    .bind(firstNearbyDay, lastNearbyDay).all();
  return {
    occupied: results.map(row => ({day: row.day, hour: row.hour, start: starts(row.day, row.hour), end: ends(row.day, row.hour)}))
      .filter(row => row.end > first && row.start < first + 25 * 3600000),
    ...(admin && {blocked: results.filter(row => row.day === day && row.service === 'Bloqueado' && isFutureHour(day, row.hour)).map(row => row.hour)}),
  };
}
async function bookingNotice(db, person) {
  const {results} = await db.prepare('SELECT month, total, seen FROM monthly_booking_notices WHERE professional = ? AND month >= ? ORDER BY month')
    .bind(person, today().slice(0, 7)).all();
  return results;
}
const json = (data, status = 200) => Response.json(data, {status, headers: {'Cache-Control': 'no-store'}});
const professionals = {
  emilly: {name: 'Emilly', table: 'bookings', secret: 'EMILLY_ADMIN_PASSWORD', whatsappEnv: 'EMILLY_WHATSAPP',
    bookingDays: [1, 2, 3, 4, 5, 6], closedDayMessage: 'A Emilly atende de segunda a sábado.', services},
  paula: {name: 'Paula', table: 'paula_bookings', secret: 'PAULA_ADMIN_PASSWORD', whatsappEnv: 'PAULA_WHATSAPP',
    bookingDays: [2, 3, 4, 5, 6], decemberBookingDays: [1, 2, 3, 4, 5, 6],
    closedDayMessage: 'A Paula atende de terça a sábado, e de segunda a sábado em dezembro.',
    services: [...services.filter(service => service !== 'Sobrancelha'), 'Penteado', 'Maquiagem', 'Mechas']},
};
function worksOn(professional, day) {
  const date = new Date(day + 'T12:00:00Z');
  const days = date.getUTCMonth() === 11 ? professional.decemberBookingDays ?? professional.bookingDays : professional.bookingDays;
  return !days || days.includes(date.getUTCDay());
}
async function availableDates(db, professional, editing) {
  const first = today();
  const last = lastDay();
  const {results} = await db.prepare(`SELECT day, hour FROM ${professional.table} WHERE day BETWEEN ? AND ?`)
    .bind(shiftDay(first, -1), shiftDay(last, 1)).all();
  const occupied = new Map();
  for (const row of results) {
    if (editing?.fromDay === row.day && editing.hour === row.hour) continue;
    if (!occupied.has(row.day)) occupied.set(row.day, []);
    occupied.get(row.day).push({start:starts(row.day, row.hour), end:ends(row.day, row.hour)});
  }
  const hours = editing?.hour <= lastBookingHour ? [...new Set([...scheduleHours, editing.hour])] : scheduleHours;
  const days = [];
  for (let day = first; day <= last; day = shiftDay(day, 1)) {
    if (!worksOn(professional, day)) continue;
    const nearby = [shiftDay(day, -1), day, shiftDay(day, 1)].flatMap(date => occupied.get(date) ?? []);
    if (hours.some(hour => {
      if (!isFutureHour(day, hour) || (editing?.fromDay === day && editing.hour === hour)) return false;
      const start = starts(day, hour), end = ends(day, hour);
      return nearby.every(row => row.start >= end || row.end <= start);
    })) days.push(day);
  }
  return days;
}
const isAuthorized = (password, env, professional) =>
  !!env[professional.secret] && password === env[professional.secret];
function brazilianPhone(value) {
  if (typeof value !== 'string' || !/^\+?[\d ().-]{10,22}$/.test(value.trim())) return null;
  let digits = value.replace(/\D/g, '');
  if (digits.length > 11 && digits.startsWith('55')) digits = digits.slice(2);
  return /^[1-9]{2}(?:9\d{8}|[2-5]\d{7})$/.test(digits) ? '55' + digits : null;
}

async function sendBookingEmail(env, {date, hour, name, services, person}) {
  const id = crypto.randomUUID();
  const panel = `https://${person}.estudiopaulaferreira.workers.dev/`;
  const subject = `Novo agendamento · ${date} às ${hour}`;
  const message = `Novo agendamento no Studio Paula Ferreira\n\nData: ${date}\nHorário: ${hour} (Brasília)\nCliente: ${name}\nServiços: ${services}\n\nPainel: ${panel}`;
  const body = JSON.stringify({
    id, person, subject, body: message, secret: env.BOOKING_EMAIL_SECRET,
  });
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const response = await fetch(env.BOOKING_GOOGLE_URL, {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body,
        signal: AbortSignal.timeout(5000),
      });
      if (response.ok && (await response.json()).ok === true) return;
      if (response.status !== 429 && response.status < 500) {
        console.error('Falha no aviso de agendamento por e-mail:', response.status);
        return;
      }
    } catch {
      // Retry transient network errors using the same idempotency key.
    }
  }
  console.error('Envio do aviso de agendamento por e-mail indisponível.');
}
function isGoogleMailConfigured(env) {
  return /^https:\/\/script\.google\.com\/macros\/s\/[A-Za-z0-9_-]+\/exec$/.test(env.BOOKING_GOOGLE_URL ?? '') &&
    (env.BOOKING_EMAIL_SECRET?.length ?? 0) >= 32;
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (request.method === 'GET' && ['/assets/capa-salao.webp', '/assets/capa-salao-vertical.webp'].includes(url.pathname)) {
      const image = url.pathname.endsWith('-vertical.webp') ? portraitCover : salonCover;
      return new Response(Uint8Array.from(atob(image), character => character.charCodeAt(0)), {
        headers: {'Content-Type': 'image/webp', 'Cache-Control': 'public, max-age=86400'},
      });
    }
    try {
      const person = url.searchParams.get('profissional') ?? 'emilly';
      const professional = Object.hasOwn(professionals, person) ? professionals[person] : null;
      if (!professional) return json({error: 'Profissional indisponível.'}, 404);
      const {table} = professional;
      if (url.pathname === '/api/datas') {
        let editing;
        if (request.method === 'POST') {
          const {password, fromDay, hour} = await request.json();
          if (!isAuthorized(password, env, professional)) return json({error: 'Senha incorreta.'}, 401);
          if (typeof fromDay !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(fromDay) ||
              typeof hour !== 'string' || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(hour)) return json({error: 'Reserva inválida.'}, 400);
          editing = {fromDay, hour};
        } else if (request.method !== 'GET') {
          return json({error: 'Método indisponível.'}, 405);
        }
        return json({days: await availableDates(env.DB, professional, editing)});
      }
      if (request.method === 'GET' && ['/', '/agendar', '/emilly', '/paula', '/painel', '/painel/paula'].includes(url.pathname)) {
        const landing = url.pathname === '/' ? home : url.pathname === '/agendar' ? chooseProfessional : null;
        const pagePerson = url.pathname.endsWith('/paula') ? 'paula' : 'emilly';
        return new Response(landing ?? page(pagePerson, url.pathname.startsWith('/painel')), {headers: {'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store'}});
      }
      if (url.pathname === '/api/dia' && request.method === 'POST') {
        const {password, action, fromDay, hour, toDay, toHour, through, month} = await request.json();
        if (!isAuthorized(password, env, professional)) {
          return json({error: 'Senha incorreta.'}, 401);
        }
        const day = url.searchParams.get('day') || today();
        if (action === 'read-notices') {
          if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month) || !Number.isSafeInteger(through) || through < 0) return json({error: 'Aviso inválido.'}, 400);
          await env.DB.prepare('UPDATE monthly_booking_notices SET seen = MAX(seen, MIN(total, ?)) WHERE professional = ? AND month = ?')
            .bind(through, person, month).run();
          return json({notice: await bookingNotice(env.DB, person)});
        }
        if (action === 'cancel') {
          const result = await env.DB.prepare(`DELETE FROM ${table} WHERE day = ? AND hour = ? AND service <> 'Bloqueado'`).bind(fromDay, hour).run();
          return result.meta.changes ? json({ok: true}) : json({error: 'Reserva não encontrada.'}, 404);
        }
        if (action === 'reschedule') {
          const targetHour = toHour ?? hour;
          if (!validDate(toDay) || !worksOn(professional, toDay) ||
              (targetHour === hour ? !isFutureHour(toDay, targetHour) || targetHour > lastBookingHour : !isBookingHour(toDay, targetHour)) ||
              (toDay === fromDay && targetHour === hour)) {
            return json({error: 'Escolha uma nova data ou horário disponível.'}, 400);
          }
          const result = await env.DB.prepare(`UPDATE ${table} SET day = ?, hour = ?
            WHERE day = ? AND hour = ? AND service <> 'Bloqueado'
            AND NOT EXISTS (SELECT 1 FROM ${table} WHERE NOT (day = ? AND hour = ?) AND ${overlaps})`)
            .bind(toDay, targetHour, fromDay, hour, fromDay, hour, ...overlapBounds(toDay, targetHour)).run();
          return result.meta.changes ? json({ok: true}) : json({error: 'Reserva não encontrada ou horário ocupado.'}, 409);
        }
        if (day === 'all') {
          const {results} = await env.DB.prepare(`SELECT day, hour, name, service, phone FROM ${table}
            WHERE day BETWEEN ? AND ? AND service <> 'Bloqueado' ORDER BY day, hour`)
            .bind(today(), dayFormat.format(new Date(Date.now() + 60 * 86400000))).all();
          return json({bookings: results.map(row => ({...row, endsAt: ends(row.day, row.hour)}))
            .filter(row => row.endsAt > Date.now()), notice: await bookingNotice(env.DB, person)});
        }
        if (!validDate(day)) return json({error: 'Data inválida.'}, 400);
        const {results} = await env.DB.prepare(`SELECT day, hour, name, service, phone FROM ${table} WHERE day = ? ORDER BY hour`).bind(day).all();
        return json({bookings: results.filter(row => ends(day, row.hour) > Date.now()).map(row => ({...row, endsAt: ends(day, row.hour)}))});
      }
      if (url.pathname !== '/api/agenda') return json({error: 'Página indisponível.'}, 404);
      const day = url.searchParams.get('day') || '';
      if (!validDate(day)) {
        return json({error: 'Escolha uma data nos próximos 60 dias.'}, 400);
      }
      if (!worksOn(professional, day)) return json({error: professional.closedDayMessage}, 400);
      if (request.method === 'GET') {
        return json(await availability(env.DB, table, day, false));
      }
      if (request.method !== 'POST') return json({error: 'Método indisponível.'}, 405);
      const {name, service, hour, password, action, phone} = await request.json();
      if (action) {
        if (!isAuthorized(password, env, professional)) return json({error: 'Senha incorreta.'}, 401);
        if (action === 'availability') {
          return json(await availability(env.DB, table, day, true));
        }
        if (!isFutureHour(day, hour)) return json({error: 'Escolha um horário futuro.'}, 400);
        if (action === 'unblock') {
          await env.DB.prepare(`DELETE FROM ${table} WHERE day = ? AND hour = ? AND service = 'Bloqueado'`).bind(day, hour).run();
          return json({ok: true});
        }
        if (action !== 'block') return json({error: 'Opção inválida.'}, 400);
        if (!isBookingHour(day, hour)) return json({error: 'Escolha um horário de meia em meia hora.'}, 400);
        const result = await env.DB.prepare(`INSERT INTO ${table} (day, hour, name, service) SELECT ?, ?, ?, 'Bloqueado' WHERE NOT EXISTS (SELECT 1 FROM ${table} WHERE ${overlaps})`).bind(day, hour, 'Horário reservado pela ' + professional.name, ...overlapBounds(day, hour)).run();
        return result.meta.changes ? json({ok: true}, 201) : json({error: 'Esse horário já foi ocupado.'}, 409);
      }
      const requestedServices = Array.isArray(service) ? service : [service];
      if (requestedServices.length > maxServices) return json({error: 'Escolha no máximo 4 serviços.'}, 400);
      if (selagens.every(item => requestedServices.includes(item))) return json({error: 'Escolha apenas um tipo de selagem.'}, 400);
      if (!isBookingHour(day, hour) || requestedServices.length === 0 ||
          !requestedServices.every(item => professional.services.includes(item)) || typeof name !== 'string' || name.trim().length < 2 || name.trim().length > 80) {
        return json({error: 'Confira o nome, o serviço e o horário.'}, 400);
      }
      const contact = brazilianPhone(phone);
      if (!contact && ((phone !== undefined && phone !== '') || !isAuthorized(password, env, professional))) {
        return json({error: 'Informe um número de telefone válido com DDD.'}, 400);
      }
      const serviceList = [...new Set(requestedServices)].join(', ');
      const result = await env.DB.prepare(`INSERT INTO ${table} (day, hour, name, service, phone) SELECT ?, ?, ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM ${table} WHERE ${overlaps})`).bind(day, hour, name.trim(), serviceList, contact, ...overlapBounds(day, hour)).run();
      if (!result.meta.changes) return json({error: 'Esse horário acabou de ser reservado. Escolha outro.'}, 409);
      const date = day.split('-').reverse().join('/');
      if (ctx?.waitUntil && isGoogleMailConfigured(env) &&
          !isAuthorized(password, env, professional)) {
        ctx.waitUntil(sendBookingEmail(env, {date, hour, name:name.trim(), services:serviceList, person}));
      }
      const message = `Oi, ${professional.name}! Agendei um atendimento para ${date} às ${hour} e gostaria de conversar sobre o agendamento.`;
      const whatsapp = env[professional.whatsappEnv];
      return json({ok: true, whatsapp: /^\d{10,15}$/.test(whatsapp ?? '') ?
        `https://wa.me/${whatsapp}?text=${encodeURIComponent(message)}` : null}, 201);
    } catch (error) {
      if (error instanceof SyntaxError) return json({error: 'Confira os dados enviados.'}, 400);
      console.error(error.message);
      return json({error: 'A agenda está temporariamente indisponível. Tente novamente.'}, 503);
    }
  }
};

const page = (person, isPanel) => `<!doctype html>
<html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Studio Paula Ferreira · ${professionals[person].name}</title>
<style>
:root{font:16px system-ui,sans-serif;color:#352133;background:#f9f3f6;--plum:#64294d;--line:#e6d5df}
*{box-sizing:border-box}body{margin:0}header{background:#30182a;color:#fff;padding:1.2rem max(5vw,1.25rem);display:flex;justify-content:space-between;align-items:center;gap:1rem;flex-wrap:wrap}header a{color:inherit;text-decoration:none}.brand{font:1.35rem Georgia,serif}.nav{font-size:.9rem;border:1px solid #966984;border-radius:999px;padding:.65rem .9rem}
main{max-width:1050px;margin:0 auto;padding:clamp(2rem,6vw,5.5rem) 1.25rem}.layout{display:grid;grid-template-columns:.85fr 1.15fr;gap:clamp(2rem,7vw,6rem);align-items:start}.intro{padding-top:1rem}.intro p{line-height:1.6;color:#664c5d;max-width:30ch}.tag{font-size:.875rem;letter-spacing:.13em;text-transform:uppercase;color:var(--plum);font-weight:700}h1{font:clamp(3rem,8vw,6rem)/.94 Georgia,serif;letter-spacing:-.055em;margin:1.1rem 0 1.4rem}h1 em{color:var(--plum);font-weight:normal}h2{font:1.85rem Georgia,serif;margin:0 0 1.25rem}.card{background:#fff;border:1px solid var(--line);border-radius:1.4rem;padding:clamp(1.15rem,4vw,2rem);box-shadow:0 20px 55px #57274b10}.fields{display:grid;gap:1rem}.pair{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:.85rem}.pair label{min-width:0}label,legend{font-size:.92rem;font-weight:650}input,select,button{font:inherit}input,select{margin-top:.35rem;padding:.7rem .65rem;border:1px solid #ccb9c5;border-radius:.6rem;display:block;width:100%;min-width:0;background:white;color:inherit}fieldset{border:0;margin:0;padding:0;min-width:0}legend{padding:0 0 .5rem}.serviceOptions{display:grid;gap:.55rem;padding-top:.75rem}.serviceOptions label{display:flex;align-items:center;gap:.45rem}.serviceOptions input{width:auto;margin:0}.panelTabs,.monthNav{display:flex;gap:.5rem;align-items:center;flex-wrap:wrap}.panelTabs button,.monthNav button{padding:.55rem .8rem}.panelTabs [aria-pressed=true]{background:var(--plum);color:#fff}.monthNav{justify-content:space-between;margin-bottom:.85rem}.monthNav strong{text-transform:capitalize}.slot{border:1px solid var(--line);border-radius:.55rem;background:#fcf7fa;color:var(--plum);padding:.55rem .3rem}.submit{background:var(--plum);color:white}.submit{border:0;border-radius:.65rem;padding:.8rem 1rem;font-weight:700;width:100%}button{cursor:pointer}button:disabled{opacity:.5;cursor:default}.muted,#feedback,#panelStatus{color:#664c5d;line-height:1.5;margin:0}.rows{list-style:none;padding:0;margin:0}.rows li{display:flex;gap:1rem;padding:.8rem 0;border-bottom:1px solid var(--line)}.rows time{font-weight:700;color:var(--plum)}.rows small{display:block;color:#664c5d;margin-top:.2rem}footer{padding:0 1.25rem 2rem;text-align:center;color:#664c5d;font-size:.875rem}[hidden]{display:none!important}:focus-visible{outline:3px solid #b46093;outline-offset:3px}@media(max-width:720px){.layout{grid-template-columns:1fr;gap:1.75rem}.intro{padding:0}h1{margin:.6rem 0}}@media(max-width:420px){.pair{grid-template-columns:minmax(0,1fr)}}
.header-actions{display:flex;align-items:center;gap:.6rem;flex-shrink:0}
.notice-bell{position:relative;display:grid;place-items:center;width:2.75rem;height:2.75rem;border:1px solid #966984;border-radius:.8rem;background:#512a45;color:#fff5fa}
.bell-icon{position:relative;display:block;width:1.05rem;height:.95rem;border:1.5px solid currentColor;border-radius:.65rem .65rem .3rem .3rem}
.bell-icon::after{content:"";position:absolute;left:50%;bottom:-.26rem;width:.28rem;height:.18rem;border-radius:0 0 1rem 1rem;background:currentColor;transform:translateX(-50%)}
.logout-button{min-height:2.75rem;padding:0 .75rem;border:1px solid #966984;border-radius:.8rem;background:transparent;color:#fff5fa}
.admin header{padding: .85rem max(4vw,1rem);gap:.75rem;flex-wrap:nowrap}
.admin .brand{font-size:clamp(1rem,4.5vw,1.35rem);line-height:1.15}
.admin .layout{grid-template-columns:minmax(0,1fr);gap:1rem;max-width:46rem;padding:clamp(1.25rem,5vw,3rem) 1rem}
.admin .intro{padding:0}
.admin h1{font-size:clamp(2.1rem,7vw,3.5rem);line-height:1.08;margin:0}
.admin .card{border-radius:1.1rem;box-shadow:0 8px 28px #57274b0c}
.admin #panelHome .slot{min-height:2.75rem;font-weight:650}
.admin #panelTabs{gap:.4rem}
.admin #panelTabs button{min-height:2.75rem;padding:.55rem .65rem}
.admin .rows li{min-width:0}
.admin .rows li>div{min-width:0;overflow-wrap:anywhere}
.admin .rows li time{white-space:nowrap}
.rows small{line-height:1.45}
.booking-actions{display:flex;flex-wrap:wrap;gap:.4rem;margin-top:.65rem}
.booking-actions .slot{padding:.55rem .65rem;text-decoration:none}
.public-agenda{display:inline-block;margin-top:.55rem;color:var(--plum)}
.whatsapp-contact{display:block;text-align:center;text-decoration:none;padding:.75rem 1rem;font-weight:700}
.confirmation-dialog{position:fixed;inset:0;margin:auto;width:min(calc(100% - 3.5rem),22rem);max-width:none;max-height:calc(100dvh - 2rem);overflow:auto;padding:clamp(.85rem,4vw,1.35rem);text-align:center;color:inherit;box-shadow:0 18px 60px #30182a55}
.confirmation-dialog::backdrop{background:#30182a73;backdrop-filter:blur(7px);-webkit-backdrop-filter:blur(7px)}
.confirmation-mark{display:grid;place-items:center;width:2.75rem;height:2.75rem;margin:0 auto .85rem;border-radius:50%;background:#f4e5ee;color:var(--plum);font-size:1.4rem;font-weight:700}
.confirmation-dialog h2{font-size:clamp(1.4rem,5.7vw,1.95rem);line-height:1.1;margin:0 0 .4rem;text-wrap:balance}
.confirmation-summary{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));margin:1.15rem 0 1.3rem;padding:.85rem 0;border:1px solid var(--line);border-radius:.85rem;background:#fbf5f9}
.confirmation-summary>div{min-width:0;padding:0 .65rem}
.confirmation-summary>div+div{border-inline-start:1px solid var(--line)}
.confirmation-summary dt{color:#664c5d;font-size:.875rem}
.confirmation-summary dd{margin:.25rem 0 0;color:#352133;font-weight:700}
.confirmation-dialog .fields{gap:.55rem}
.confirmation-dialog .whatsapp-contact{padding:.65rem .55rem;font-size:.9rem}
.confirmation-close{min-height:2.75rem;padding:.4rem .8rem;border:0;background:transparent;color:var(--plum);font-weight:650}
input,select{font-size:1rem}
#availability:not(:empty){padding:.65rem .75rem;border-radius:.55rem;background:#f9f0f5;font-size:.9rem}
.notice-bell.has-notices{border-color:#f6a5c7;box-shadow:0 0 0 2px #f6a5c755}
#noticeCount{position:absolute;top:-.3rem;right:-.35rem;display:grid;place-items:center;min-width:1.15rem;height:1.15rem;padding:0 .2rem;border:1px solid #30182a;border-radius:999px;background:#f6a5c7;color:#30182a;font:700 .7rem/1 system-ui,sans-serif}
.notice-bell.has-notices>span:first-child{display:block;transform-origin:50% 15%;animation:ring-bell 3s ease-in-out infinite}
@keyframes ring-bell{0%,30%,100%{transform:rotate(0)}6%,18%{transform:rotate(19deg)}12%,24%{transform:rotate(-17deg)}}
@media(prefers-reduced-motion:reduce){.notice-bell.has-notices>span:first-child{animation:none}}
.hours-picker summary{padding:.7rem .65rem;border:1px solid #ccb9c5;border-radius:.6rem;cursor:pointer}
.hours-picker summary[aria-disabled=true]{opacity:.55;cursor:default}
.hour-options{display:grid;grid-template-columns:repeat(auto-fit,minmax(4rem,1fr));gap:.4rem;max-height:13rem;overflow:auto;padding:.5rem 0}
.service-picker{border:1px solid #ccb9c5;border-radius:.6rem;padding:.7rem .65rem;width:100%;text-align:left;background:#fff;color:inherit}
.serviceOptions label{min-height:2.75rem;cursor:pointer}
.serviceOptions label:has(input:disabled){opacity:.55;cursor:default}
.serviceOptions input{width:1.15rem;height:1.15rem;accent-color:var(--plum)}
</style></head>
<body${isPanel ? ' class="admin"' : ''}><header><a class="brand" href="/">Studio Paula Ferreira</a><a class="nav" id="backToProfessionals" href="/#agendamento" hidden>Voltar para a escolha</a><div class="header-actions" id="headerActions" hidden><button class="notice-bell" id="noticeButton" type="button" aria-label="Notificações" aria-controls="bookingNotice" aria-expanded="false"><span class="bell-icon" aria-hidden="true"></span><span id="noticeCount" aria-hidden="true" hidden></span></button><button type="button" class="logout-button" id="logout" hidden>Sair</button></div></header>
<main class="layout"><section class="intro">${isPanel ? `<h1>Painel da ${professionals[person].name}</h1>` : `<span class="tag">Agenda do Studio</span><h1>Seu horário<br>com a <em>${professionals[person].name}</em></h1><p>Escolha o serviço, o dia e um horário disponível para o seu atendimento.</p>`}</section>
<div class="fields"><nav id="panelTabs" class="panelTabs" aria-label="Área do painel" hidden><button type="button" class="slot" id="showHome">Início</button><button type="button" class="slot" id="showAppointments" aria-pressed="false">Agendamentos</button><button type="button" class="slot" id="showBooking" aria-pressed="false">Novo agendamento</button></nav>
<section class="card fields" id="panelHome" aria-label="Opções do painel" hidden><button class="submit" type="button" id="homeAppointments">Ver agendamentos</button><button class="slot" type="button" id="homeBooking">Novo agendamento</button></section>
<section class="card" id="panel" hidden><h2 id="panelTitle">Entrar no painel</h2><form class="fields" id="login"><label>Senha da ${professionals[person].name}<input id="password" type="password" autocomplete="current-password" required></label><button class="submit">Entrar</button></form><div id="monthNav" class="monthNav" hidden><button type="button" class="slot" id="prevMonth" aria-label="Mês anterior">←</button><strong id="monthLabel" aria-live="polite"></strong><button type="button" class="slot" id="nextMonth" aria-label="Próximo mês">→</button></div><p id="panelStatus" role="status"></p><a id="cancelContact" class="slot whatsapp-contact" target="_blank" rel="noopener noreferrer" hidden>Avisar cancelamento pelo WhatsApp</a><ul class="rows" id="rows"></ul></section>
<section class="card" id="booking"><h2 id="bookingTitle">Agendar atendimento</h2><form id="reserve" class="fields">
<p id="rescheduleDetails" class="muted" hidden></p>
<fieldset id="service" class="services"><legend>Serviços</legend>
<button type="button" id="serviceSummary" class="service-picker" aria-expanded="false" aria-controls="serviceOptions" aria-describedby="serviceHelp">Escolha até 4 serviços</button><div id="serviceOptions" class="serviceOptions" hidden>
<p id="serviceHelp" class="muted">Até 4 serviços. Escolha apenas um tipo de selagem.</p>
${professionals[person].services.map(service => `<label><input type="checkbox" name="service" value="${service}"> ${service}</label>`).join('')}
</div></fieldset>
<label>Datas disponíveis<select id="day" aria-describedby="availability" required disabled></select></label>
<fieldset id="hoursField"><legend>Horários disponíveis</legend><details id="hoursPicker" class="hours-picker"><summary id="hourSummary" aria-describedby="availability" aria-disabled="true">Escolha um horário</summary><div id="hourOptions" class="hour-options"></div></details></fieldset><p id="availability" class="muted" role="status"></p>
<label id="nameField"><span id="nameLabel">Seu nome</span><input id="name" autocomplete="name" minlength="2" maxlength="80" required placeholder="Como podemos chamar você?"></label>
<div id="phoneField"><label>Telefone com DDD${isPanel ? ' (opcional)' : ''}<input id="phone" type="tel" autocomplete="tel" inputmode="tel" maxlength="22" aria-describedby="phoneHelp"${isPanel ? '' : ' required'} placeholder="(35) 99999-9999"></label><p id="phoneHelp" class="muted">A profissional pode usar esse número para avisar sobre mudanças no atendimento.</p></div>
<button id="confirm" class="submit" disabled>Confirmar agendamento</button><button id="block" type="button" class="slot" hidden disabled>Bloquear horário selecionado</button><div id="blocked" class="fields" hidden></div><button id="stopEditing" class="slot" type="button" hidden>Desistir da remarcação</button><p id="feedback" role="status"></p>
<a id="rescheduleContact" class="slot whatsapp-contact" target="_blank" rel="noopener noreferrer" hidden>Avisar remarcação pelo WhatsApp</a>
</form></section></div>
</main><dialog id="bookingConfirmation" class="card confirmation-dialog" aria-labelledby="confirmationTitle" aria-describedby="confirmationProfessional">
<span class="confirmation-mark" aria-hidden="true">✓</span>
<h2 id="confirmationTitle">Agendamento confirmado</h2><p id="confirmationProfessional" class="muted">Com ${professionals[person].name}</p>
<dl class="confirmation-summary">
  <div><dt>Data</dt><dd><time id="confirmationDate"></time></dd></div>
  <div><dt>Horário</dt><dd><time id="confirmationTime"></time></dd></div>
</dl>
<div class="fields"><a id="whatsappContact" class="submit whatsapp-contact" target="_blank" rel="noopener noreferrer" aria-label="Conversar sobre o agendamento com ${professionals[person].name} no WhatsApp">Conversar sobre o agendamento</a>
<form method="dialog"><button class="confirmation-close" autofocus>Fechar</button></form></div>
</dialog><aside id="bookingNotice" hidden style="position:fixed;z-index:2;inset:auto 1rem 1rem auto;width:min(24rem,calc(100% - 2rem));padding:1rem;border:1px solid #e4ccd9;border-radius:.85rem;background:#fff;color:#532440;box-shadow:0 8px 32px #53244030">
<p id="bookingNoticeText" role="status" style="margin:0 0 .75rem"></p><button id="dismissNotice" class="slot" type="button">Dispensar aviso</button>
</aside><footer>Horários de Brasília${isPanel ? `<br><a class="public-agenda" href="/${person}">Página de agendamento</a>` : ' · Studio Paula Ferreira'}</footer>
<script>
const el = id => document.getElementById(id);
const admin = location.pathname.startsWith('/painel');
const serviceInputs = [...el('service').querySelectorAll('input')];
const chosenServices = () => serviceInputs.filter(input => input.checked).map(input => input.value);
function updateServiceSummary() {
  const selection = chosenServices();
  const selagens = ${JSON.stringify(selagens)};
  const selectedSelagem = selagens.some(item => selection.includes(item));
  for (const input of serviceInputs) {
    input.disabled = !input.checked && (selection.length >= ${maxServices} || (selectedSelagem && selagens.includes(input.value)));
  }
  el('serviceSummary').textContent = selection.length ? selection.join(', ') : 'Escolha até 4 serviços';
}
el('service').onchange = updateServiceSummary;
const hoursPicker = el('hoursPicker');
const hourSummary = el('hourSummary');
const hourOptions = el('hourOptions');
const serviceSummary = el('serviceSummary');
const serviceOptions = el('serviceOptions');
function showServices(open) {
  serviceOptions.hidden = !open;
  serviceSummary.setAttribute('aria-expanded', String(open));
}
serviceSummary.onclick = () => showServices(serviceOptions.hidden);
function closeOutside(event) {
  if (!el('service').contains(event.target)) showServices(false);
  if (!hoursPicker.contains(event.target)) hoursPicker.open = false;
}
document.addEventListener('pointerdown', closeOutside);
el('service').addEventListener('keydown', event => {
  if (event.key !== 'Escape' || serviceOptions.hidden) return;
  showServices(false);
  serviceSummary.focus();
});
hoursPicker.addEventListener('keydown', event => {
  if (event.key !== 'Escape' || !hoursPicker.open) return;
  hoursPicker.open = false;
  hourSummary.focus();
});
function disableHourPicker(disabled) {
  hourSummary.setAttribute('aria-disabled', String(disabled));
  if (disabled) hoursPicker.open = false;
}
hourSummary.onclick = event => {
  if (hourSummary.getAttribute('aria-disabled') === 'true') event.preventDefault();
};
const fmt = new Intl.DateTimeFormat('sv-SE', {timeZone:'America/Sao_Paulo'});
let selected = '', update = 0, saving = false, password = '', bookings = [], waiting = false;
let occupied = [], editing = null;
async function api(path, payload) {
  const response = await fetch(path, payload ? {method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(payload)} : undefined);
  const body = await response.json();
  if (!response.ok) throw new Error(body.error);
  return body;
}
function agendaPath() { return '/api/agenda?profissional=${person}&day=' + encodeURIComponent(el('day').value); }
const scheduleHours = ${JSON.stringify(scheduleHours)};
async function loadDates(preferred = el('day').value) {
  const revision = ++update;
  const dateField = el('day');
  dateField.disabled = true;
  selected = '';
  el('confirm').disabled = true;
  el('block').disabled = true;
  disableHourPicker(true);
  hourSummary.textContent = 'Escolha um horário';
  el('blocked').replaceChildren();
  dateField.replaceChildren(new Option('Buscando datas…', ''));
  el('availability').textContent = '';
  try {
    const data = await api('/api/datas?profissional=${person}', editing ? {password, fromDay:editing.day, hour:editing.hour} : undefined);
    if (revision !== update) return;
    dateField.replaceChildren(...data.days.map(day => new Option(dateLabel.format(new Date(day + 'T12:00:00Z')), day)));
    if (!data.days.length) {
      dateField.add(new Option('Nenhuma data disponível', ''));
      el('availability').textContent = 'Nenhum horário disponível nos próximos 60 dias.';
      return;
    }
    dateField.value = data.days.includes(preferred) ? preferred : data.days[0];
    dateField.disabled = saving;
    await loadHours();
  } catch (error) {
    if (revision === update) {
      dateField.replaceChildren(new Option('Datas indisponíveis', ''));
      el('availability').textContent = error.message;
    }
  }
}
async function loadHours() {
  const revision = ++update;
  selected = '';
  el('confirm').disabled = true;
  el('block').disabled = true;
  disableHourPicker(true);
  hourOptions.replaceChildren();
  hourSummary.textContent = 'Escolha um horário';
  occupied = [];
  el('blocked').replaceChildren();
  el('availability').textContent = 'Buscando horários…';
  if (!el('day').value) {el('availability').textContent = 'Escolha uma data.'; return;}
  try {
    const data = await api(agendaPath(), admin ? {action:'availability', password} : undefined);
    if (revision !== update) return;
    occupied = data.occupied;
    const hours = new Set(scheduleHours);
    if (editing && editing.hour <= '${lastBookingHour}') hours.add(editing.hour);
    const availableHours = [...hours].sort().filter(canBook);
    const selectedDay = el('day').value;
    const hasHours = availableHours.some(hour => !(editing?.day === selectedDay && editing.hour === hour));
    if (!hasHours) {
      const dateField = el('day');
      dateField.remove(dateField.selectedIndex);
      if (dateField.options.length) {
        dateField.selectedIndex = 0;
        await loadHours();
      } else {
        dateField.add(new Option('Nenhuma data disponível', ''));
        dateField.disabled = true;
        el('availability').textContent = 'Nenhum horário disponível nos próximos 60 dias.';
      }
      return;
    }
    for (const hour of availableHours) {
      const option = document.createElement('button');
      option.type = 'button';
      option.className = 'slot';
      option.textContent = hour;
      option.onclick = () => {
        selected = hour;
        hourSummary.textContent = hour;
        hoursPicker.open = false;
        el('feedback').textContent = '';
        checkHour();
        hourSummary.focus();
      };
      hourOptions.append(option);
    }
    el('availability').textContent = '';
    disableHourPicker(saving);
    if (editing && availableHours.includes(editing.hour)) {
      selected = editing.hour;
      hourSummary.textContent = selected;
      checkHour();
    }
    for (const hour of data.blocked || []) {
      const button = document.createElement('button');
      button.type = 'button'; button.className = 'slot';
      button.textContent = 'Liberar ' + hour;
      button.onclick = () => changeAvailability('unblock', hour);
      el('blocked').append(button);
    }
  } catch (error) { if (revision === update) el('availability').textContent = error.message; }
}
function canBook(hour) {
  const day = el('day').value;
  const start = Date.parse(day + 'T' + hour + ':00-03:00');
  const end = start + (hour === '08:30' ? 30 : 60) * 60000;
  return start > Date.now() && !occupied.some(row => !(editing?.day === row.day && editing.hour === row.hour) &&
    row.start < end && row.end > start);
}
function checkHour() {
  if (!canBook(selected)) selected = '';
  const unchanged = editing && el('day').value === editing.day && selected === editing.hour;
  el('confirm').disabled = saving || !selected || unchanged;
  el('block').disabled = saving || !selected;
}
const dateLabel = new Intl.DateTimeFormat('pt-BR', {weekday:'long', day:'numeric', month:'long', timeZone:'UTC'});
const firstDay = new Date(fmt.format(new Date()) + 'T00:00:00Z');
const monthLabel = new Intl.DateTimeFormat('pt-BR', {month:'long', year:'numeric', timeZone:'UTC'});
const months = [];
let visibleMonth = 0, panelView = 'login';
function showPanel(view) {
  if (panelView === 'booking' && view !== 'booking') ++update;
  if (view !== 'booking' && editing) stopEditing();
  panelView = view;
  el('panelHome').hidden = view !== 'home';
  el('panel').hidden = view !== 'login' && view !== 'appointments';
  el('booking').hidden = view !== 'booking';
  el('showHome').hidden = view === 'home';
  el('showAppointments').hidden = view === 'home';
  el('showBooking').hidden = view === 'home';
  el('showAppointments').setAttribute('aria-pressed', String(view === 'appointments'));
  el('showBooking').setAttribute('aria-pressed', String(view === 'booking'));
  el('panelTitle').textContent = view === 'login' ? 'Entrar no painel' : 'Agendamentos marcados';
  if (view === 'appointments') renderBookings();
  el('panelTabs').hidden = view === 'home' || view === 'login';
}
function navigatePanel(view) {
  if (view !== panelView) history.pushState({panelView:view}, '');
  showPanel(view);
}
el('showHome').onclick = () => navigatePanel('home');
el('homeAppointments').onclick = el('showAppointments').onclick = () => { navigatePanel('appointments'); refresh(); };
el('homeBooking').onclick = el('showBooking').onclick = () => { if (editing) stopEditing(); navigatePanel('booking'); loadDates(); };
el('prevMonth').onclick = () => { if (visibleMonth > 0) { visibleMonth--; renderBookings(); } };
el('nextMonth').onclick = () => { if (visibleMonth < months.length - 1) { visibleMonth++; renderBookings(); } };
for (let offset = 0; offset <= 60; offset++) {
  const date = new Date(firstDay.getTime() + offset * 86400000);
  const value = date.toISOString().slice(0, 10);
  const month = value.slice(0, 7);
  if (months.at(-1) !== month) months.push(month);
}
el('day').onchange = () => { el('feedback').textContent = ''; loadHours(); };
function stopEditing() {
  editing = null;
  el('confirm').textContent = 'Confirmar agendamento';
  el('name').disabled = false;
  el('nameField').hidden = false;
  el('phone').disabled = false;
  el('phoneField').hidden = false;
  el('service').hidden = false;
  el('hoursField').hidden = false;
  el('blocked').hidden = !admin;
  el('rescheduleDetails').hidden = true;
  el('block').hidden = !admin;
  el('bookingTitle').textContent = 'Novo agendamento';
  el('stopEditing').hidden = true;
  checkHour();
}
el('stopEditing').onclick = () => { stopEditing(); loadDates(); };
async function manageBooking(action, row, target = {}) {
  await api('/api/dia?profissional=${person}', {action, fromDay:row.day, hour:row.hour, password, ...target});
}
function setCustomerContact(link, row, message) {
  link.hidden = !row?.phone;
  if (row?.phone) link.href = 'https://wa.me/' + row.phone + '?text=' + encodeURIComponent(message);
  else link.removeAttribute('href');
}
const contactTimers = new Map();
function showTemporaryContact(id, row, message) {
  clearTimeout(contactTimers.get(id));
  contactTimers.delete(id);
  const link = el(id);
  setCustomerContact(link, row, message);
  if (row?.phone) {
    contactTimers.set(id, setTimeout(() => {
      setCustomerContact(link);
      contactTimers.delete(id);
    }, 30_000));
  }
}
el('reserve').onsubmit = async event => {
  event.preventDefault();
  if (!selected || saving) return;
  const services = chosenServices();
  if (!editing && !services.length) {
    el('feedback').textContent = 'Escolha pelo menos um serviço.';
    showServices(true);
    serviceInputs[0].focus();
    return;
  }
  saving = true; el('confirm').disabled = true; el('block').disabled = true; el('day').disabled = true; disableHourPicker(true);
  const hour = selected;
  const bookingDay = el('day').value;
  const date = bookingDay.split('-').reverse().join('/');
  const attempt = password;
  showTemporaryContact('rescheduleContact');
  el('feedback').textContent = 'Confirmando…';
  try {
    if (editing) {
      const original = editing;
      await manageBooking('reschedule', original, {toDay:bookingDay, toHour:hour});
      if (password !== attempt) return;
      showTemporaryContact('rescheduleContact', original, 'Oi, ' + original.name + '! Seu atendimento com ${professionals[person].name} foi remarcado para ' + date + ' às ' + hour + '.');
      stopEditing();
    } else {
      const confirmation = await api(agendaPath(), {hour, name:el('name').value, phone:el('phone').value.trim(), service:services, ...(admin && {password})});
      if (!admin) {
        el('whatsappContact').hidden = !confirmation.whatsapp;
        if (confirmation.whatsapp) el('whatsappContact').href = confirmation.whatsapp;
        else el('whatsappContact').removeAttribute('href');
        el('confirmationDate').dateTime = bookingDay;
        el('confirmationDate').textContent = date;
        el('confirmationTime').dateTime = hour;
        el('confirmationTime').textContent = hour;
        el('bookingConfirmation').showModal();
      }
    }
    el('feedback').textContent = 'Agendamento confirmado para ' + date + ' às ' + hour + '.';
    el('name').value = '';
    el('phone').value = '';
    for (const input of serviceInputs) input.checked = false;
    updateServiceSummary();
    showServices(false);
    if (admin) {
      visibleMonth = months.indexOf(bookingDay.slice(0, 7));
      refresh();
    }
  } catch (error) { el('feedback').textContent = error.message; }
  finally { saving = false; if (!admin || panelView === 'booking') await loadDates(bookingDay); }
};
async function changeAvailability(action, hour) {
  if (saving || !hour) return;
  saving = true; el('confirm').disabled = true; el('block').disabled = true; el('day').disabled = true; disableHourPicker(true);
  try {
    await api(agendaPath(), {action, hour, password});
    el('feedback').textContent = hour + (action === 'block' ? ' bloqueado.' : ' liberado.');
    refresh();
  } catch (error) { el('feedback').textContent = error.message; }
  finally { saving = false; if (password && panelView === 'booking') await loadDates(); }
}
el('block').onclick = () => changeAvailability('block', selected);
function renderBookings() {
  if (panelView !== 'appointments') return;
  const month = months[visibleMonth];
  el('monthLabel').textContent = monthLabel.format(new Date(month + '-01T00:00:00Z'));
  el('prevMonth').disabled = visibleMonth === 0;
  el('nextMonth').disabled = visibleMonth === months.length - 1;
  const remaining = bookings.filter(row => row.day.startsWith(month) && row.endsAt > Date.now());
  el('rows').replaceChildren(...remaining.map(row => {
    const item = document.createElement('li');
    const time = document.createElement('time');
    time.textContent = row.day.split('-').slice(1).reverse().join('/') + ' às ' + row.hour;
    const details = document.createElement('div');
    details.textContent = row.name;
    const service = document.createElement('small');
    service.textContent = row.service;
    details.append(service);
    if (row.service !== 'Bloqueado') {
      const cancel = document.createElement('button');
      cancel.className = 'slot'; cancel.textContent = 'Cancelar';
      cancel.onclick = () => {
        if (window.confirm('Cancelar o atendimento de ' + row.name + ' às ' + row.hour + '?')) {
          const attempt = password;
          showTemporaryContact('cancelContact');
          manageBooking('cancel', row).then(() => {
            if (password !== attempt) return;
            if (editing === row) stopEditing();
            el('panelStatus').textContent = 'Atendimento cancelado.';
            showTemporaryContact('cancelContact', row, 'Oi, ' + row.name + '! Seu atendimento com ${professionals[person].name} de ' + row.day.split('-').reverse().join('/') + ' às ' + row.hour + ' foi cancelado.');
            refresh();
          }).catch(error => { el('panelStatus').textContent = error.message; });
        }
      };
      const reschedule = document.createElement('button');
      reschedule.className = 'slot'; reschedule.textContent = 'Remarcar';
      reschedule.onclick = () => {
        editing = row;
        el('confirm').textContent = 'Confirmar remarcação';
        el('name').disabled = true;
        el('nameField').hidden = true;
        el('phone').disabled = true;
        el('phoneField').hidden = true;
        showTemporaryContact('rescheduleContact');
        showServices(false);
        el('service').hidden = true;
        el('blocked').hidden = true;
        el('block').hidden = true;
        el('bookingTitle').textContent = 'Remarcar atendimento de ' + row.name;
        el('rescheduleDetails').textContent = row.service;
        el('rescheduleDetails').hidden = false;
        el('stopEditing').hidden = false;
        el('feedback').textContent = '';
        navigatePanel('booking');
        loadDates(row.day).then(() => { if (editing === row && !el('day').disabled) el('day').focus(); });
      };
      const actions = document.createElement('div');
      actions.className = 'booking-actions';
      actions.append(cancel, reschedule);
      if (row.phone) {
        const contact = document.createElement('a');
        contact.className = 'slot';
        contact.textContent = 'WhatsApp da cliente';
        contact.target = '_blank';
        contact.rel = 'noopener noreferrer';
        setCustomerContact(contact, row, 'Oi, ' + row.name + '! Aqui é ${professionals[person].name}, do Studio Paula Ferreira. Gostaria de conversar sobre seu agendamento.');
        actions.append(contact);
      }
      details.append(actions);
    }
    item.append(time, details); return item;
  }));
  el('panelStatus').textContent = remaining.length ? '' : 'Nenhum agendamento neste mês.';
  readVisibleMonth();
}
const notices = new Map();
const readingMonths = new Set();
function showNotice(visible) {
  el('bookingNotice').hidden = !visible;
  el('noticeButton').setAttribute('aria-expanded', String(visible));
}
function renderNotice() {
  const pending = [...notices.values()].filter(row => row.total > row.seen);
  const unread = pending.reduce((count, row) => count + row.total - row.seen, 0);
  const message = unread === 1 ? 'Novo agendamento na sua agenda.' :
    unread > 1 ? unread + ' novos agendamentos na sua agenda.' :
    el('login').hidden ? 'Nenhum aviso novo.' : 'Entre no painel para ver seus avisos.';
  const pendingMonths = pending.map(row => monthLabel.format(new Date(row.month + '-01T00:00:00Z')));
  el('bookingNoticeText').textContent = pendingMonths.length ? message + ' ' + pendingMonths.join(', ') + '.' : message;
  el('noticeCount').textContent = unread > 99 ? '99+' : unread;
  el('noticeCount').hidden = !unread;
  el('dismissNotice').textContent = 'Fechar';
  el('noticeButton').setAttribute('aria-label', 'Notificações. ' + message);
  el('noticeButton').classList.toggle('has-notices', !!unread);
}
function syncNotice(rows) {
  for (const row of rows) {
    const previous = notices.get(row.month);
    notices.set(row.month, {month:row.month, total:Math.max(previous?.total ?? 0, row.total), seen:Math.max(previous?.seen ?? 0, row.seen)});
  }
  for (const month of notices.keys()) {
    if (month < fmt.format(new Date()).slice(0, 7)) notices.delete(month);
  }
  renderNotice();
}
el('dismissNotice').onclick = () => { showNotice(false); el('noticeButton').focus(); };
async function readVisibleMonth() {
  const month = months[visibleMonth];
  const notice = notices.get(month);
  if (!password || document.hidden || !notice || notice.total === notice.seen || readingMonths.has(month)) return;
  const attempt = password;
  readingMonths.add(month);
  try {
    const data = await api('/api/dia?profissional=${person}', {password:attempt, action:'read-notices', month, through:notice.total});
    if (password !== attempt) return;
    syncNotice(data.notice);
  } catch (error) {
    if (password === attempt) el('panelStatus').textContent = error.message;
  } finally {
    readingMonths.delete(month);
  }
}
el('noticeButton').onclick = () => {
  renderNotice();
  showNotice(el('bookingNotice').hidden);
  if (!document.hidden) refresh();
};
async function refresh() {
  if (!password || waiting) return;
  waiting = true;
  const attempt = password;
  try {
    const data = await api('/api/dia?profissional=${person}&day=all', {password:attempt});
    if (password !== attempt) return;
    bookings = data.bookings;
    if (!el('login').hidden) { el('panelTabs').hidden = false; el('monthNav').hidden = false; history.replaceState({panelView:'home'}, ''); showPanel('home'); el('homeAppointments').focus(); }
    el('login').hidden = true; el('logout').hidden = false;
    syncNotice(data.notice);
    el('password').value = '';
    renderBookings();
  } catch (error) {
    if (password !== attempt) return;
    el('panelStatus').textContent = error.message;
    if (!el('login').hidden) password = '';
  } finally { waiting = false; }
}
el('login').onsubmit = event => { event.preventDefault(); if (!waiting) { password = el('password').value; refresh(); } };
el('logout').onclick = () => { password = ''; bookings = []; notices.clear(); showNotice(false); ++update; stopEditing(); el('name').value = ''; el('phone').value = ''; showTemporaryContact('cancelContact'); showTemporaryContact('rescheduleContact'); el('feedback').textContent = ''; el('rows').replaceChildren(); el('panelStatus').textContent = ''; visibleMonth = 0; el('panelTabs').hidden = true; el('monthNav').hidden = true; history.replaceState(null, ''); showPanel('login'); el('login').hidden = false; el('logout').hidden = true; renderNotice(); el('password').focus(); };
if (admin) {
  el('booking').hidden = true; el('panel').hidden = false;
  el('headerActions').hidden = false;
  el('bookingTitle').textContent = 'Novo agendamento';
  el('nameLabel').textContent = 'Nome da cliente';
  el('name').placeholder = 'Digite o nome da cliente';
  el('block').hidden = false; el('blocked').hidden = false;
  setInterval(refresh, 12000);
  window.addEventListener('popstate', event => {
    if (el('login').hidden) {
      const view = event.state?.panelView ?? 'home';
      showPanel(view);
      if (view === 'booking') loadDates();
      if (view === 'appointments') refresh();
    }
  });
  document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });
  setInterval(() => { if (bookings.some(row => row.endsAt <= Date.now())) { bookings = bookings.filter(row => row.endsAt > Date.now()); renderBookings(); } }, 1000);
} else { el('backToProfessionals').hidden = false; loadDates(); }
</script></body></html>`;

const landingHead = `<!doctype html>
<html lang="pt-BR">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="theme-color" content="#291420">
<title>Studio Paula Ferreira</title>
<style>
*{box-sizing:border-box}
body{margin:0;background:#fbf3f8;color:#3f2337;font:1rem/1.5 system-ui,sans-serif}
html.cover-page,.cover-page body{width:100%;min-height:100%;background:#291420}
html.cover-page{overscroll-behavior:none}
h1,h2{font-family:Georgia,serif;font-weight:400;line-height:1.06;margin:0}
.cover{position:relative;isolation:isolate;overflow:hidden;display:grid;place-items:center;width:100%;min-height:100vh;min-height:100lvh;padding:max(2rem,env(safe-area-inset-top)) max(1.25rem,env(safe-area-inset-right)) max(2rem,env(safe-area-inset-bottom)) max(1.25rem,env(safe-area-inset-left));text-align:center;background:#291420;color:#fff5fa}
.salon-scene{position:absolute;inset:0;z-index:-1;overflow:hidden;pointer-events:none}
.salon-scene::before,.salon-scene::after{content:"";position:absolute;inset:0}
.salon-scene::before{background:url('/assets/capa-salao-vertical.webp?v=4') center / cover;animation:salon-light 18s ease-in-out infinite alternate;opacity:.92}
.salon-scene::after{background:linear-gradient(180deg,#220e2266 0%,#2913233d 52%,#1b0c17b3 100%)}
.salon-light{position:absolute;width:clamp(2.5rem,7vw,6rem);aspect-ratio:1;border-radius:50%;background:radial-gradient(circle,#fff7df 0 4%,#ffda9eb3 10%,#ffb56e50 30%,transparent 70%);animation:light-drift 7s linear infinite;opacity:.12;--drift:12vw}
.salon-light:nth-child(1){top:20%;left:12%}
.salon-light:nth-child(2){top:27%;right:12%;animation-delay:-2.1s;--drift:-12vw}
.salon-light:nth-child(3){top:12%;right:29%;animation-delay:-3.6s;--drift:-9vw}
.salon-light:nth-child(4){top:56%;left:17%;animation-delay:-1.1s}
.salon-light:nth-child(5){top:52%;right:13%;animation-delay:-5.6s;--drift:-12vw}
@media(orientation:portrait){.salon-light{width:clamp(2.5rem,12vw,4.5rem);animation-duration:6s}}
@keyframes light-drift{
  0%{opacity:0;transform:translate(0,14svh) scale(.68)}
  18%{opacity:.9}
  55%{opacity:1;transform:translate(var(--drift),0) scale(1.05)}
  78%{opacity:.65}
  100%{opacity:0;transform:translate(0,-18svh) scale(.72)}
}
@keyframes salon-light{
  from{opacity:.92}
  to{opacity:1}
}
.action{display:inline-block;border-radius:.65rem;padding:.85rem 1.4rem;font-weight:700;text-align:center;text-decoration:none}
.cover-content{width:100%;display:grid;justify-items:center;gap:clamp(1.5rem,5vh,2.75rem)}
.cover .action{background:#fff5fa;color:#482039;box-shadow:0 6px 28px #1e0d20aa}
.cover h1{font-size:clamp(2rem,11vw,8.5rem);letter-spacing:-.045em;text-wrap:balance;text-shadow:0 3px 25px #1a0b17d9}
.cover h1 span{display:block;margin-bottom:.8rem;font:700 clamp(.8rem,2.7vw,1.05rem)/1.4 system-ui,sans-serif;letter-spacing:.22em;text-transform:uppercase}
@media (orientation:portrait){.cover-content{min-height:62svh;align-content:space-between}.cover h1{margin-top:clamp(2rem,15svh,10rem);font-size:clamp(2.15rem,10.65vw,5.35rem)}}
.agendamento{min-height:100svh;max-width:46rem;margin:auto;padding:3.5rem 1.25rem 4.5rem;display:grid;align-content:center}
h1{font-size:clamp(1.9rem,6vw,3rem)}
p{margin:.7rem 0 1.4rem}
.professionals{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,12rem),1fr));gap:.75rem}
.professionals .action{background:#6f3057;color:white}
.choice-sheet{position:fixed;inset:0;width:min(calc(100% - 2rem),38rem);max-width:none;max-height:calc(100svh - 2rem);margin:auto;padding:1.6rem 1.25rem;border:0;border-radius:1.4rem;background:#fbf3f8;color:#3f2337;box-shadow:0 12px 44px #210c2860;overflow:auto}
.choice-sheet[open]{animation:sheet-in .32s ease-out}
.choice-sheet::backdrop{background:#210d223d}
.choice-sheet h2{font-size:clamp(1.8rem,6vw,2.65rem);margin:1.35rem 0 clamp(1.5rem,5vw,2rem);padding-inline:.5rem;line-height:1.15;text-align:center;text-wrap:balance}
.close-sheet{position:absolute;top:.75rem;right:.75rem;width:2.75rem;height:2.75rem;border:0;border-radius:50%;background:#f1e2eb;color:#3f2337;font:1.6rem/1 system-ui,sans-serif;cursor:pointer}
@keyframes sheet-in{from{transform:translateY(65vh)}to{transform:translateY(0)}}
a:focus-visible{outline:3px solid #ab5086;outline-offset:4px}
@media(prefers-reduced-motion:reduce){.salon-scene::before,.salon-light,.choice-sheet[open]{animation:none}}
</style>
</head>`;

const professionalLinks = `<div class="professionals">
    <a class="action" href="/emilly">Emilly</a>
    <a class="action" href="/paula">Paula</a>
  </div>`;

const home = landingHead.replace('<html lang="pt-BR">', '<html lang="pt-BR" class="cover-page">') + `
<body><main>
<section class="cover" aria-labelledby="studio-title">
  <div class="salon-scene" aria-hidden="true">
    <span class="salon-light"></span><span class="salon-light"></span><span class="salon-light"></span>
    <span class="salon-light"></span><span class="salon-light"></span>
  </div>
  <div class="cover-content">
    <h1 id="studio-title"><span>Studio</span>Paula Ferreira</h1>
    <a class="action" id="open-choice" href="/agendar" aria-haspopup="dialog">Agendar atendimento</a>
  </div>
</section>
</main>
<dialog class="choice-sheet" id="choice-sheet" aria-labelledby="choice-title">
  <form method="dialog"><button class="close-sheet" aria-label="Fechar" autofocus>×</button></form>
  <h2 id="choice-title">Escolha sua profissional</h2>
  ${professionalLinks}
</dialog>
<script>
const choice = document.getElementById('choice-sheet');
if (typeof choice.showModal === 'function') {
  const openChoice = document.getElementById('open-choice');
  const choiceHash = '#agendamento';
  function restoreChoice() {
    if (location.hash === choiceHash) {
      if (!choice.open) choice.showModal();
    } else if (choice.open) {
      choice.close();
    }
  }
  openChoice.addEventListener('click', event => {
    event.preventDefault();
    if (location.hash !== choiceHash) history.pushState({choiceOpen:true}, '', choiceHash);
    restoreChoice();
  });
  choice.addEventListener('close', () => {
    if (location.hash !== choiceHash) return;
    if (history.state?.choiceOpen) history.back();
    else history.replaceState(null, '', location.pathname + location.search);
  });
  window.addEventListener('popstate', restoreChoice);
  window.addEventListener('pageshow', restoreChoice);
  restoreChoice();
}
</script></body></html>`;

const chooseProfessional = landingHead + `
<body><main class="agendamento">
  <h1>Escolha sua profissional</h1>
  <p>Veja os serviços e os horários disponíveis.</p>
  ${professionalLinks}
</main></body></html>`;
