export const statusLabels = {
  available: 'Свободен', charging: 'Заряжается', occupied: 'Занят', reserved: 'Забронирован',
  offline: 'Не в сети', fault: 'Неисправен', unknown: 'Статус неизвестен',
};

const demoInventory = [
  {
    id: 'DEMO-GOMEL', name: 'Гомель · тестовая станция', address: 'Гомель, 52.467669, 30.980601', lat: 52.467669, lng: 30.980601,
    tariffBynKwh: 0.65,
    connectors: [{ id: 'A', type: 'CCS2', maxKw: 120 }, { id: 'B', type: 'GB/T DC', maxKw: 120 }],
  },
  {
    id: 'DEMO-01', name: 'Северный парк', address: 'Минск, район Нововиленской', lat: 53.9252, lng: 27.5511,
    tariffBynKwh: 0.65,
    connectors: [
      { id: 'A', type: 'CCS2', maxKw: 120 }, { id: 'B', type: 'GB/T DC', maxKw: 120 }, { id: 'C', type: 'Type 2', maxKw: 22 },
    ],
  },
  {
    id: 'DEMO-02', name: 'Городской хаб', address: 'Минск, район площади Победы', lat: 53.9094, lng: 27.5818,
    tariffBynKwh: 0.65,
    connectors: [{ id: 'A', type: 'CCS2', maxKw: 150 }, { id: 'B', type: 'GB/T DC', maxKw: 90 }],
  },
  {
    id: 'DEMO-03', name: 'Южный терминал', address: 'Минск, район Аэродромной', lat: 53.8728, lng: 27.5476,
    tariffBynKwh: 0.48,
    connectors: [{ id: 'A', type: 'Type 2', maxKw: 22 }, { id: 'B', type: 'Type 2', maxKw: 22 }],
  },
];

const text = (value) => typeof value === 'string' ? value.trim() : '';
const nonnegative = (value) => Number.isFinite(value) && value >= 0 ? value : null;

function httpsLink(value) {
  if (typeof value !== 'string' || !value) return null;
  try {
    const url = new URL(value);
    if (url.protocol === 'https:' && !url.username && !url.password) return url.href;
  } catch {
    // The catalog link is optional.
  }
  return null;
}

function uniqueById(items) {
  const seen = new Set();
  return items.filter((item) => {
    if (!item.id || seen.has(item.id)) return false;
    seen.add(item.id);
    return true;
  });
}

export function readInventory(config) {
  const examples = Array.isArray(config.testStations) ? config.testStations : [];
  const entries = config.demo === true ? [...examples, ...demoInventory] : config.stations;
  if (!Array.isArray(entries)) return [];

  return uniqueById(entries.filter((station) => station && Number.isFinite(station.lat) && Number.isFinite(station.lng)
    && Math.abs(station.lat) <= 85 && Math.abs(station.lng) <= 180).map((station) => ({
    id: text(station.id), name: text(station.name) || text(station.id), address: text(station.address),
    lat: station.lat, lng: station.lng, tariffBynKwh: nonnegative(station.tariffBynKwh), malankaUrl: text(station.malankaUrl),
    chargePoints: Number.isInteger(station.chargePoints) && station.chargePoints > 0 ? station.chargePoints : null,
    powerPerPointKw: nonnegative(station.powerPerPointKw), catalogUrl: httpsLink(station.catalogUrl),
    connectorTypes: Array.isArray(station.connectorTypes) ? station.connectorTypes.map(text).filter(Boolean) : [],
    connectors: uniqueById((Array.isArray(station.connectors) ? station.connectors : []).filter(Boolean).map((connector) => ({
      id: text(connector.id), type: text(connector.type), maxKw: nonnegative(connector.maxKw),
      qrCode: text(connector.qrCode), qrUrl: text(connector.qrUrl),
    }))),
  })));
}

export function demoSnapshot(now = Date.now()) {
  const at = (offsetMinutes) => new Date(now + offsetMinutes * 60_000).toISOString();
  return {
    updatedAt: at(0),
    stations: [
      { id: 'DEMO-GOMEL', connectors: [
        { id: 'A', status: 'charging', powerKw: 61.2, energyKwh: 17.4, startedAt: at(-18), estimatedEndAt: at(23), socPercent: 48 },
        { id: 'B', status: 'available' },
      ] },
      { id: 'DEMO-01', connectors: [
        { id: 'A', status: 'available' },
        { id: 'B', status: 'charging', powerKw: 52.4, energyKwh: 18.4, startedAt: at(-24), estimatedEndAt: at(16), socPercent: 67 },
        { id: 'C', status: 'available' },
      ] },
      { id: 'DEMO-02', connectors: [
        { id: 'A', status: 'charging', powerKw: 48.8, energyKwh: 15.8, startedAt: at(-21), socPercent: 52 },
        { id: 'B', status: 'charging', powerKw: 23.1, energyKwh: 7.6, startedAt: at(-23), estimatedEndAt: at(34) },
      ] },
      { id: 'DEMO-03', connectors: [{ id: 'A', status: 'available' }, { id: 'B', status: 'offline' }] },
    ],
  };
}

export function parseTime(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T.*(?:Z|[+-]\d{2}:\d{2})$/i.test(value)) return null;
  const time = Date.parse(value);
  return Number.isFinite(time) ? time : null;
}

export function readSnapshot(payload) {
  const updatedAt = parseTime(payload?.updatedAt);
  if (updatedAt === null || !Array.isArray(payload?.stations)) throw new Error('Некорректный формат телеметрии');

  const byId = new Map();
  for (const station of payload.stations) {
    if (!text(station?.id) || !Array.isArray(station.connectors) || byId.has(station.id)) continue;
    const connectors = new Map();
    for (const connector of station.connectors) {
      if (!text(connector?.id) || connectors.has(connector.id)) continue;
      const status = typeof connector.status === 'string' && Object.hasOwn(statusLabels, connector.status) ? connector.status : 'unknown';
      const charging = status === 'charging';
      const busy = charging || status === 'occupied' || status === 'reserved';
      connectors.set(connector.id, {
        status,
        powerKw: charging ? nonnegative(connector.powerKw) : null,
        energyKwh: charging ? nonnegative(connector.energyKwh) : null,
        socPercent: charging && nonnegative(connector.socPercent) !== null && connector.socPercent <= 100 ? connector.socPercent : null,
        startedAt: busy ? parseTime(connector.startedAt) : null,
        estimatedEndAt: busy ? parseTime(connector.estimatedEndAt) : null,
      });
    }
    byId.set(station.id, connectors);
  }
  return { updatedAt, byId };
}

export function endpointUrl(value, base) {
  if (!text(value)) return null;
  const url = new URL(value, base);
  const loopback = ['localhost', '127.0.0.1', '[::1]'];
  const local = loopback.includes(new URL(base).hostname) && loopback.includes(url.hostname);
  if ((url.protocol !== 'https:' && !(local && url.protocol === 'http:')) || url.username || url.password) {
    throw new Error('Для телеметрии нужен адрес HTTPS');
  }
  return url.href;
}

function summarize(connectors) {
  const summary = { available: 0, charging: 0, busy: 0, unknown: 0, powerKw: 0, missingPower: 0, total: connectors.length };
  for (const connector of connectors) {
    if (connector.status === 'available') summary.available++;
    if (connector.status === 'unknown') summary.unknown++;
    if (['occupied', 'reserved', 'charging'].includes(connector.status)) summary.busy++;
    if (connector.status === 'charging') {
      summary.charging++;
      if (connector.powerKw === null) summary.missingPower++;
      else summary.powerKw += connector.powerKw;
    }
  }
  return summary;
}

export function joinStations(inventory, snapshot) {
  return inventory.map((station) => {
    const readings = snapshot?.byId.get(station.id);
    const connectors = station.connectors.map((connector) => ({
      ...connector,
      ...(readings?.get(connector.id) ?? {
        status: 'unknown', powerKw: null, energyKwh: null, socPercent: null, startedAt: null, estimatedEndAt: null,
      }),
    }));
    const stats = summarize(connectors);
    let status = 'unknown';
    if (stats.available) status = 'available';
    else if (!stats.unknown && stats.busy) status = 'busy';
    else if (!stats.unknown && stats.total) status = 'offline';
    return { ...station, connectors, stats, status };
  });
}

export function fleetStats(stations) {
  return summarize(stations.flatMap((station) => station.connectors));
}

export function estimateCharge(capacity, from, to, power, tariff) {
  if (![capacity, from, to, power].every(Number.isFinite) || capacity <= 0 || from < 0 || to > 100 || to <= from || power <= 0) return null;
  const energyKwh = capacity * ((to - from) / 100);
  return {
    energyKwh,
    minutes: Math.max(1, Math.ceil(energyKwh / power * 60 - 1e-9)),
    cost: nonnegative(tariff) === null ? null : energyKwh * tariff,
  };
}

export const DEFAULT_MALANKA = 'https://customer.malankabn.by/map';

export function malankaLink(value, config) {
  try {
    const url = new URL(value);
    const allowed = ['customer.malankabn.by', 'malankabn.by', 'www.malankabn.by',
      ...(Array.isArray(config.qrAllowedHosts) ? config.qrAllowedHosts : [])];
    if (url.protocol === 'https:' && !url.username && !url.password && !url.port && allowed.includes(url.hostname)) return url.href;
  } catch {
    // QR payloads may contain station identifiers instead of URLs.
  }
  return null;
}

export function resolveQr(raw, inventory, config) {
  const value = text(raw);
  const fallback = malankaLink(config.malankaUrl, config) ?? DEFAULT_MALANKA;
  const direct = malankaLink(value, config);
  for (const station of inventory) {
    const connector = station.connectors.find((item) => item.qrCode === value || (direct && malankaLink(item.qrUrl, config) === direct));
    if (connector && value) {
      const connectorUrl = malankaLink(connector.qrUrl, config) ?? direct;
      const stationUrl = malankaLink(station.malankaUrl, config);
      return { station, connector, url: connectorUrl ?? stationUrl ?? fallback, target: connectorUrl ? 'connector' : stationUrl ? 'station' : 'map' };
    }
  }
  return { url: direct ?? fallback, target: direct ? 'operator' : 'map' };
}
