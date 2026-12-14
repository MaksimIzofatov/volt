import { createHash, timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { readInventory, readSnapshot } from './station-data.mjs';

const configPath = process.env.VOLT_CONFIG || new URL('./config.json', import.meta.url);
const config = JSON.parse(await readFile(configPath, 'utf8'));
const inventory = new Map(readInventory({ ...config, demo: false }).map((station) => [station.id, new Set(station.connectors.map((connector) => connector.id))]));
const token = process.env.VOLT_TELEMETRY_TOKEN;
const pagesOrigin = process.env.VOLT_PAGES_ORIGIN || 'http://localhost:8080';
const port = Number(process.env.VOLT_TELEMETRY_PORT || 8787);

if (!inventory.size) throw new Error('Добавьте станции в stations файла конфигурации сервера.');
if (!token || token.length < 32 || /\s/.test(token)) throw new Error('Укажите случайный VOLT_TELEMETRY_TOKEN длиной не менее 32 символов без пробелов.');
const origin = new URL(pagesOrigin);
const local = ['localhost', '127.0.0.1', '[::1]'].includes(origin.hostname);
if (origin.origin !== pagesOrigin || (origin.protocol !== 'https:' && !(local && origin.protocol === 'http:'))) {
  throw new Error('VOLT_PAGES_ORIGIN должен содержать origin страницы без пути и завершающего слеша.');
}
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Укажите допустимый VOLT_TELEMETRY_PORT.');

const digest = (value) => createHash('sha256').update(value).digest();
const authorized = digest(`Bearer ${token}`);
const readings = new Map();
const maxBytes = 64 * 1024;
const staleMs = (Number.isFinite(config.staleAfterSeconds) ? Math.min(3600, Math.max(10, config.staleAfterSeconds)) : 120) * 1000;

function send(response, status, value) {
  response.statusCode = status;
  if (value === undefined) response.end();
  else response.setHeader('Content-Type', 'application/json; charset=utf-8').end(JSON.stringify(value));
}

async function receive(request, response) {
  if (!timingSafeEqual(digest(request.headers.authorization ?? ''), authorized)) {
    send(response, 401, { error: 'Authorization required' });
    return;
  }
  if (request.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json') {
    send(response, 415, { error: 'Expected application/json' });
    return;
  }

  const chunks = [];
  let bytes = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    bytes += chunk.length;
    if (bytes > maxBytes) {
      request.resume();
      send(response, 413, { error: 'Payload too large' });
      return;
    }
    chunks.push(chunk);
  }

  let source;
  let snapshot;
  try {
    source = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    snapshot = readSnapshot({ updatedAt: source?.updatedAt, stations: [source] });
  } catch {
    send(response, 400, { error: 'Expected id, updatedAt and connectors' });
    return;
  }
  const { id } = source;
  const connectorIds = inventory.get(id);
  if (!connectorIds) {
    send(response, 404, { error: 'Station is outside the configured fleet' });
    return;
  }
  if (snapshot.updatedAt > Date.now() + 60_000 || Date.now() - snapshot.updatedAt > staleMs) {
    send(response, 400, { error: 'Timestamp is outside the freshness window' });
    return;
  }
  const last = readings.get(id);
  if (last && last.updatedAt > snapshot.updatedAt) {
    send(response, 409, { error: 'A newer snapshot is already stored' });
    return;
  }
  const incoming = snapshot.byId.get(id);
  if (!incoming || !incoming.size || [...incoming.keys()].some((connectorId) => !connectorIds.has(connectorId))) {
    send(response, 400, { error: 'Use connector identifiers from the configured station' });
    return;
  }

  if (!last || last.updatedAt < snapshot.updatedAt) {
    const connectors = Array.from(incoming, ([connectorId, values]) => ({
      ...values,
      id: connectorId,
      startedAt: values.startedAt === null ? null : new Date(values.startedAt).toISOString(),
      estimatedEndAt: values.estimatedEndAt === null ? null : new Date(values.estimatedEndAt).toISOString(),
    }));
    readings.set(id, { updatedAt: snapshot.updatedAt, station: { id, connectors } });
  }
  send(response, 204);
}

const server = createServer({ headersTimeout: 10_000, requestTimeout: 15_000 }, (request, response) => {
  response.setHeader('Cache-Control', 'no-store');
  if (request.url !== '/telemetry') {
    send(response, 404, { error: 'Not found' });
    return;
  }
  if (request.method === 'POST') {
    receive(request, response).catch(() => {
      if (!response.destroyed && !response.headersSent) send(response, 400, { error: 'Could not read the payload' });
    });
    return;
  }
  if (request.method !== 'GET') {
    response.setHeader('Allow', 'GET, POST');
    send(response, 405, { error: 'Method not allowed' });
    return;
  }
  response.setHeader('Vary', 'Origin');
  if (request.headers.origin === pagesOrigin) response.setHeader('Access-Control-Allow-Origin', pagesOrigin);
  if (!readings.size) {
    send(response, 503, { error: 'Waiting for station telemetry' });
    return;
  }

  const freshSince = Date.now() - staleMs;
  let latest = 0;
  const stations = [];
  for (const { updatedAt, station } of readings.values()) {
    latest = Math.max(latest, updatedAt);
    if (updatedAt >= freshSince) stations.push(station);
  }
  send(response, 200, { updatedAt: new Date(latest).toISOString(), stations });
});

server.listen(port, '127.0.0.1', () => console.log(`Приёмник телеметрии: http://127.0.0.1:${port}/telemetry`));
