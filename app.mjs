import {
  DEFAULT_MALANKA, demoSnapshot, endpointUrl, estimateCharge, fleetStats, joinStations, malankaLink,
  readInventory, readSnapshot, statusLabels,
} from './station-data.mjs';
import { setupScanner } from './qr.mjs';

const el = (id) => document.getElementById(id);
const set = (id, value) => { el(id).textContent = value; };
const number = new Intl.NumberFormat('ru-BY', { maximumFractionDigits: 1 });
const money = new Intl.NumberFormat('ru-BY', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const dateTime = new Intl.DateTimeFormat('ru-BY', {
  timeZone: 'Europe/Minsk', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit',
});
const icon = (name) => `<svg class="ico" aria-hidden="true"><use href="#i-${name}"/></svg>`;
const html = (value) => String(value).replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);

let config = {};
let inventory = [];
let stations = [];
let endpoint = null;
let snapshot = null;
let mode = 'wait';
let dataError = '';
let lastRefreshFailed = false;
let readingRequest;
let catalogRequest;
let catalogContents;
let filter = 'all';
let detailStationId = '';
let pollTimer;
let map;
let mapTiles;
let tileErrorTimer;
let installEvent;
const markers = new Map();
const configUrl = new URL('./config.json', import.meta.url);
const calc = el('calc-form');
const calcStation = el('calc-station');
const stationDialog = el('station-dialog');
const refreshButton = el('refresh');
const calcDefaultNote = 'Время зависит от средней мощности, которую принимает автомобиль. Расчёт стоимости включает только энергию.';

function safeSeconds(value, fallback, min, max) {
  return Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : fallback;
}

function duration(minutes) {
  const hours = Math.floor(minutes / 60);
  const remainder = minutes % 60;
  return `${hours ? `${hours} ч` : ''}${hours && remainder ? ' ' : ''}${remainder || !hours ? `${remainder} мин` : ''}`;
}

function plural(value, forms) {
  const tens = value % 100;
  const last = value % 10;
  if (tens >= 11 && tens <= 14) return forms[2];
  if (last === 1) return forms[0];
  return last >= 2 && last <= 4 ? forms[1] : forms[2];
}

function since(value) {
  if (value === null || value > Date.now()) return '—';
  const minutes = Math.floor((Date.now() - value) / 60_000);
  return minutes ? duration(minutes) : '< 1 мин';
}

function badge(kind, value) {
  return `<span class="badge badge-${kind}"><i class="status-dot" aria-hidden="true"></i>${html(value)}</span>`;
}

function stationBadge(station) {
  const { available, busy, unknown, total } = station.stats;
  if (station.status === 'available') return `${unknown ? '≥ ' : ''}${available} ${available === 1 ? 'свободен' : 'свободны'}`;
  if (station.status === 'busy') return `${busy} из ${total} занято`;
  if (station.status === 'offline') return 'Не в сети';
  return station.catalogUrl ? 'Нет телеметрии' : 'Нет данных';
}

function currentPower(stats) {
  if (stats.unknown || stats.missingPower || !stats.total) return '—';
  return number.format(stats.powerKw);
}

function visibleStations() {
  if (filter === 'all') return stations;
  return stations.filter((station) => station.status === filter);
}

function renderMetrics() {
  const stats = fleetStats(stations);
  const count = (value) => {
    if (!stats.total || stats.unknown === stats.total || (stats.unknown && !value)) return '—';
    return stats.unknown ? `≥ ${value}` : value;
  };
  set('metric-stations', stations.length);
  set('metric-free', count(stats.available));
  set('metric-port-total', stats.total ? `из ${stats.total}` : '');
  set('metric-charging', count(stats.charging));
  set('metric-charging-unit', plural(stats.charging, ['сессия', 'сессии', 'сессий']));
  set('metric-power', currentPower(stats));
}

function renderList() {
  const selected = document.activeElement?.closest('[data-station-id]')?.dataset.stationId;
  const list = el('station-list');
  const visible = visibleStations();
  set('station-count', visible.length);
  if (!visible.length) {
    const message = stations.length ? 'По этому фильтру станций нет.' : 'Список станций пока пуст.';
    list.innerHTML = `<p class="empty">${message}</p>`;
    return;
  }
  list.innerHTML = visible.map((station) => {
    const power = currentPower(station.stats);
    const powerLabel = power === '—' ? (station.powerPerPointKw === null ? '— кВт' : `До ${number.format(station.powerPerPointKw)} кВт на пост`) : `${power} кВт сейчас`;
    return `<button type="button" class="station-tile" data-station-id="${html(station.id)}">
      <span class="station-heading"><span><strong class="station-name">${html(station.name)}</strong><span class="station-address">${html(station.address || station.id)}</span></span>
      <svg class="ico chevron" aria-hidden="true"><use href="#i-chevron"/></svg></span>
      <span class="station-foot">${badge(station.status, stationBadge(station))}<span class="station-power">${icon('bolt')}${powerLabel}</span></span>
    </button>`;
  }).join('');
  if (selected) Array.from(list.children).find((item) => item.dataset.stationId === selected)?.focus({ preventScroll: true });
}

function renderMarkers() {
  if (!map) return;
  const visible = visibleStations();
  const visibleIds = new Set(visible.map((station) => station.id));
  for (const [id, pin] of markers) {
    if (visibleIds.has(id)) continue;
    pin.marker.remove();
    markers.delete(id);
  }
  for (const station of visible) {
    const label = `${station.name} · ${stationBadge(station)}`;
    const existing = markers.get(station.id);
    const position = [station.lat, station.lng];
    if (existing?.label === label && existing.status === station.status) {
      if (!existing.marker.getLatLng().equals(position)) existing.marker.setLatLng(position);
      continue;
    }

    existing?.marker.remove();
    const marker = L.marker(position, {
      icon: L.divIcon({ className: `map-marker marker-${station.status}`, html: icon('bolt'), iconSize: [36, 36], iconAnchor: [18, 19] }),
      title: label,
    }).addTo(map);
    marker.getElement().setAttribute('aria-label', label);
    const tooltip = document.createElement('span');
    tooltip.textContent = station.name;
    marker.bindTooltip(tooltip, { direction: 'top', offset: [0, -17] });
    marker.on('click', () => openStation(station.id));
    markers.set(station.id, { marker, label, status: station.status });
  }
}

function fitMap() {
  if (!map) return;
  const points = visibleStations().map((station) => [station.lat, station.lng]);
  if (points.length) map.fitBounds(points, { padding: [49, 42], maxZoom: points.length === 1 ? 15 : 14, animate: false });
}

function focusStation(station) {
  map?.setView([station.lat, station.lng], Math.max(map.getZoom(), 15));
}

function mapTileUrl(settings) {
  return typeof settings.tileUrl === 'string' && settings.tileUrl.startsWith('https://')
    ? settings.tileUrl : 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';
}

function initMap() {
  if (!window.L) {
    el('map-message').hidden = false;
    return;
  }
  const center = Array.isArray(config.mapCenter) && config.mapCenter.length === 2
    && config.mapCenter.every(Number.isFinite) && Math.abs(config.mapCenter[0]) <= 85 && Math.abs(config.mapCenter[1]) <= 180
    ? config.mapCenter : [53.9045, 27.5615];
  map = L.map('map', { zoomControl: false, scrollWheelZoom: false, minZoom: 3, maxZoom: 19 }).setView(center, safeSeconds(config.mapZoom, 12, 3, 19));
  map.attributionControl.setPrefix(false);
  mapTiles = L.tileLayer(mapTileUrl(config), {
    maxZoom: 19,
    attribution: '© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a>',
    referrerPolicy: 'strict-origin-when-cross-origin',
  });
  let visibleTileLoaded = false;
  mapTiles.on('loading', () => { visibleTileLoaded = false; });
  mapTiles.on('tileload', () => {
    visibleTileLoaded = true;
    clearTimeout(tileErrorTimer);
    el('map-message').hidden = true;
  });
  mapTiles.on('tileerror', () => {
    clearTimeout(tileErrorTimer);
    tileErrorTimer = setTimeout(() => { el('map-message').hidden = visibleTileLoaded; }, 250);
  });
  renderMarkers();
  const initialStation = stations.find((station) => station.id === config.initialStationId);
  if (initialStation) focusStation(initialStation);
  else fitMap();
  mapTiles.addTo(map);
}

function statLine(name, value) {
  return `<div><dt>${name}</dt><dd>${html(value)}</dd></div>`;
}

function portDetails(port) {
  const busy = ['charging', 'occupied', 'reserved'].includes(port.status);
  const style = busy ? 'busy' : port.status === 'available' ? 'available' : 'unknown';
  const end = port.estimatedEndAt && port.estimatedEndAt > Date.now() ? dateTime.format(port.estimatedEndAt) : '—';
  const kw = port.powerKw === null ? '—' : `${number.format(port.powerKw)} кВт`;
  const kwh = port.energyKwh === null ? '—' : `${number.format(port.energyKwh)} кВт·ч`;
  return `<article class="port-detail"><div class="port-head"><h3>${html(`${port.id}${port.type ? ` · ${port.type}` : ''}`)}</h3>${badge(style, statusLabels[port.status])}</div>
    ${port.maxKw === null ? '' : `<p>Паспортная мощность ${number.format(port.maxKw)} кВт</p>`}
    ${busy ? `<dl class="port-data">
      ${statLine(port.status === 'charging' ? 'Заряжается' : 'Занят уже', since(port.startedAt))}${statLine('Ожид. освобождение', end)}
      ${port.status === 'charging' ? `${statLine('Мощность сейчас', kw)}${statLine('Выдано энергии', kwh)}${statLine('Заряд батареи', port.socPercent === null ? '—' : `${number.format(port.socPercent)} %`)}` : ''}
    </dl>` : ''}</article>`;
}

function renderStationDetails() {
  const station = stations.find((item) => item.id === detailStationId);
  if (!station) return;
  set('station-dialog-title', station.name);
  set('station-dialog-address', station.address ? `${station.address} · ${station.id}` : station.id);
  const tariff = station.tariffBynKwh === null ? 'Тариф уточняйте в Malanka' : `${mode === 'demo' ? 'Пример тарифа' : 'Тариф'} ${money.format(station.tariffBynKwh)} BYN за кВт·ч`;
  const ports = station.connectors.length;
  const pointCount = station.chargePoints;
  const count = pointCount ? `${pointCount} ${plural(pointCount, ['зарядный пост', 'зарядных поста', 'зарядных постов'])}`
    : `${ports} ${plural(ports, ['порт', 'порта', 'портов'])}`;
  const catalogDetails = station.connectorTypes.length ? `<article class="port-detail"><h3>Разъёмы</h3>
    <p>${html(station.connectorTypes.join(' · '))}</p></article>` : '<p class="empty">Коннекторы ещё не добавлены.</p>';
  const ratedPower = station.powerPerPointKw === null ? '' : ` · до ${number.format(station.powerPerPointKw)} кВт на пост`;
  el('station-dialog-body').innerHTML = `<p class="detail-meta">${count}${ratedPower} · ${tariff}</p>
    ${ports ? station.connectors.map(portDetails).join('') : catalogDetails}`;
  el('station-malanka').href = malankaLink(station.malankaUrl, config) ?? el('footer-malanka').href;
  const catalogLink = el('station-catalog');
  catalogLink.hidden = !station.catalogUrl;
  if (station.catalogUrl) catalogLink.href = station.catalogUrl;
  else catalogLink.removeAttribute('href');
}

function openStation(id) {
  detailStationId = id;
  renderStationDetails();
  if (!stationDialog.open) stationDialog.showModal();
}

function renderSource() {
  el('source').dataset.mode = mode;
  const sampleTime = snapshot ? dateTime.format(snapshot.updatedAt) : '';
  const labels = {
    demo: 'Демо-данные', live: `Обновлено ${sampleTime}`, inventory: 'Каталог станций',
    stale: 'Данные устарели', error: 'Данные недоступны', wait: 'Загрузка',
  };
  set('source-label', labels[mode]);
  el('source').title = mode === 'demo' ? 'Станции и показания приведены для примера' : '';
  const notice = {
    inventory: 'Телеметрия пока не подключена. Доступны список станций и паспортные данные.',
    stale: `Последние показания · ${sampleTime}. Текущие статусы и мощность появятся после обновления.`,
    error: dataError || 'Свежие показания получить не удалось. Попробуйте обновить данные.',
  }[mode];
  el('data-notice').hidden = !notice;
  if (notice) set('data-notice', notice);
}

function renderData() {
  const fresh = snapshot && !lastRefreshFailed && Date.now() - snapshot.updatedAt <= safeSeconds(config.staleAfterSeconds, 120, 10, 3600) * 1000;
  if (config.demo === true) mode = 'demo';
  else if (dataError) mode = 'error';
  else if (!endpoint) mode = 'inventory';
  else if (fresh) mode = 'live';
  else if (snapshot) mode = 'stale';
  else mode = readingRequest ? 'wait' : 'error';

  stations = joinStations(inventory, mode === 'live' || mode === 'demo' ? snapshot : null);
  renderSource();
  renderMetrics();
  renderList();
  renderMarkers();
  if (stationDialog.open) renderStationDetails();
}

async function refresh() {
  if (!endpoint || readingRequest) return;
  const source = endpoint;
  refreshButton.disabled = true;
  const controller = new AbortController();
  readingRequest = controller;
  const timeout = setTimeout(() => controller.abort(), 9000);
  try {
    const response = await fetch(source, { cache: 'no-store', credentials: 'omit', signal: controller.signal });
    if (!response.ok) throw new Error('Status request failed');
    const next = readSnapshot(await response.json());
    if (readingRequest !== controller) return;
    if (next.updatedAt > Date.now() + 60_000 || (snapshot && next.updatedAt < snapshot.updatedAt)) throw new Error('Invalid timestamp');
    snapshot = next;
    lastRefreshFailed = false;
  } catch {
    if (readingRequest === controller) lastRefreshFailed = true;
  } finally {
    clearTimeout(timeout);
    if (readingRequest === controller) {
      readingRequest = undefined;
      refreshButton.disabled = false;
      renderData();
    }
  }
}

function startPolling() {
  clearInterval(pollTimer);
  if (!endpoint || document.hidden) return;
  refresh();
  pollTimer = setInterval(refresh, safeSeconds(config.refreshSeconds, 30, 10, 600) * 1000);
}

function updateCalculation() {
  const result = estimateCharge(...['capacity', 'from', 'to', 'power', 'tariff'].map((name) => el(`calc-${name}`).valueAsNumber));
  const valid = calc.checkValidity() && result;
  set('calc-energy', valid ? `${number.format(result.energyKwh)} кВт·ч` : '—');
  set('calc-time', valid ? duration(result.minutes) : '—');
  set('calc-cost', valid && result.cost !== null ? `${money.format(result.cost)} BYN` : '—');
  set('calc-note', valid ? calcDefaultNote : 'Проверьте значения. Цель должна быть выше текущего заряда, а мощность и ёмкость — больше нуля.');
}

function useCalcStation() {
  const station = inventory.find((item) => item.id === calcStation.value);
  el('calc-tariff').value = station?.tariffBynKwh ?? '';
  updateCalculation();
}

calc.addEventListener('submit', (event) => event.preventDefault());
calc.addEventListener('input', (event) => { if (event.target !== calcStation) updateCalculation(); });
calcStation.addEventListener('change', useCalcStation);
updateCalculation();

el('station-list').addEventListener('click', (event) => {
  const row = event.target.closest('[data-station-id]');
  const station = row && stations.find((item) => item.id === row.dataset.stationId);
  if (station) {
    focusStation(station);
    openStation(station.id);
  }
});
document.querySelectorAll('[data-filter]').forEach((button) => button.addEventListener('click', () => {
  filter = button.dataset.filter;
  document.querySelectorAll('[data-filter]').forEach((item) => item.setAttribute('aria-pressed', String(item === button)));
  renderList();
  renderMarkers();
  fitMap();
}));
el('station-calc').addEventListener('click', () => {
  calcStation.value = detailStationId;
  useCalcStation();
  stationDialog.close();
  calcStation.focus({ preventScroll: true });
  window.location.hash = 'calculator';
  el('calculator').scrollIntoView();
});
el('fit-map').addEventListener('click', fitMap);
el('zoom-in').addEventListener('click', () => map?.zoomIn());
el('zoom-out').addEventListener('click', () => map?.zoomOut());
refreshButton.addEventListener('click', async () => {
  if (!await refreshCatalog()) await refresh();
});
document.addEventListener('visibilitychange', () => {
  if (document.hidden) clearInterval(pollTimer);
  else syncOnResume();
});
window.addEventListener('online', syncOnResume);
window.addEventListener('offline', () => {
  if (!endpoint) return;
  lastRefreshFailed = true;
  renderData();
});

function updateNav() {
  const hash = window.location.hash === '#calculator' ? '#calculator' : '#overview';
  document.querySelectorAll('.nav-link').forEach((link) => {
    const active = link.hash === hash;
    link.classList.toggle('is-active', active);
    if (active) link.setAttribute('aria-current', 'location');
    else link.removeAttribute('aria-current');
  });
}
window.addEventListener('hashchange', updateNav);
updateNav();

setupScanner(() => ({ config, inventory }));

function hideInstall() {
  document.querySelectorAll('[data-install]').forEach((button) => { button.hidden = true; });
}
if (matchMedia('(display-mode: standalone)').matches || navigator.standalone) hideInstall();
window.addEventListener('beforeinstallprompt', (event) => {
  event.preventDefault();
  installEvent = event;
});
window.addEventListener('appinstalled', hideInstall);
document.querySelectorAll('[data-install]').forEach((button) => button.addEventListener('click', async () => {
  if (installEvent) {
    const event = installEvent;
    installEvent = null;
    try { await event.prompt(); } catch { el('install-dialog').showModal(); }
  } else {
    el('install-dialog').showModal();
  }
}));

function applyCatalog(next, first) {
  const previous = config;
  const previousEndpoint = endpoint;
  const previousStation = inventory.find((station) => station.id === calcStation.value);
  const previousTariff = previousStation?.tariffBynKwh ?? '';
  config = next;
  dataError = '';
  endpoint = null;
  try {
    if (config.demo !== true) endpoint = endpointUrl(config.telemetryUrl, configUrl);
  } catch (error) {
    dataError = error.message;
  }
  if (first || previous.demo !== config.demo || previousEndpoint !== endpoint) {
    readingRequest?.abort();
    readingRequest = undefined;
    refreshButton.disabled = false;
    snapshot = config.demo === true ? readSnapshot(demoSnapshot()) : null;
    lastRefreshFailed = false;
  }

  inventory = readInventory(config);
  el('footer-malanka').href = malankaLink(config.malankaUrl, config) ?? DEFAULT_MALANKA;
  calcStation.length = 1;
  for (const station of inventory) calcStation.add(new Option(station.name, station.id));
  const currentStation = inventory.find((station) => station.id === previousStation?.id);
  if (currentStation) calcStation.value = currentStation.id;
  if (first && config.demo === true) {
    el('calc-tariff').value = '0.65';
  } else if (previousStation && el('calc-tariff').value === String(previousTariff)) {
    el('calc-tariff').value = currentStation?.tariffBynKwh ?? '';
  }
  updateCalculation();
  if (stationDialog.open && !inventory.some((station) => station.id === detailStationId)) stationDialog.close();
  if (mapTiles && mapTileUrl(previous) !== mapTileUrl(config)) mapTiles.setUrl(mapTileUrl(config));
  startPolling();
  renderData();
  if (!map) initMap();
}

function refreshCatalog() {
  if (catalogRequest) return catalogRequest;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 9000);
  catalogRequest = (async () => {
    try {
      const response = await fetch(configUrl, { cache: 'no-store', signal: controller.signal });
      if (!response.ok) throw new Error('Invalid config');
      const contents = await response.text();
      if (catalogContents === contents) return false;
      const next = JSON.parse(contents);
      if (!next || Array.isArray(next) || typeof next !== 'object') throw new Error('Invalid config');
      applyCatalog(next, catalogContents === undefined);
      catalogContents = contents;
      return true;
    } catch {
      if (catalogContents === undefined) {
        dataError = 'Не удалось прочитать config.json. Проверьте конфигурацию проекта.';
        renderData();
      }
      return false;
    } finally {
      clearTimeout(timeout);
      catalogRequest = undefined;
    }
  })();
  return catalogRequest;
}

async function syncOnResume() {
  if (!await refreshCatalog()) startPolling();
}

syncOnResume();
setInterval(() => { if (!document.hidden) refreshCatalog(); }, 60_000);
setInterval(() => {
  if (document.hidden) return;
  if (mode === 'live' && Date.now() - snapshot.updatedAt > safeSeconds(config.staleAfterSeconds, 120, 10, 3600) * 1000) renderData();
  else if (stationDialog.open) renderStationDetails();
}, 15_000);

if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js').catch((error) => console.warn('Офлайн-режим недоступен', error));
  });
}
