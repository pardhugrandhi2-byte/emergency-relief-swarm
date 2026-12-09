import { env } from '../config/env.js';
import { describeWeatherCode } from '../utils/geo.js';
import { logger } from '../utils/logger.js';

/**
 * Backend-only Open-Meteo weather client with 10-minute per-node cache.
 * Fetches precipitation, rain probability, wind speed/gusts, and weather code.
 * Gracefully falls back to deterministic regional telemetry if offline.
 */
export class WeatherService {
  constructor({
    cacheTtlMs = env.weatherCacheTtlMs,
    fetchImpl = globalThis.fetch,
    disableLive = env.disableLiveWeather
  } = {}) {
    this.cacheTtlMs = cacheTtlMs;
    this.fetchImpl = fetchImpl;
    this.disableLive = disableLive;
    this.cache = new Map();
  }

  _cacheKey(lat, lng) {
    return `${lat.toFixed(3)},${lng.toFixed(3)}`;
  }

  getCached(node) {
    const key = this._cacheKey(node.lat, node.lng);
    const entry = this.cache.get(key);
    if (!entry) return null;
    if (Date.now() - entry.fetchedAt > this.cacheTtlMs) {
      this.cache.delete(key);
      return null;
    }
    return entry.data;
  }

  _setCache(node, data) {
    const key = this._cacheKey(node.lat, node.lng);
    this.cache.set(key, {
      fetchedAt: Date.now(),
      data
    });
  }

  _deterministicFallback(node) {
    // Coastal/low-elevation nodes get slightly higher baseline moisture/wind
    const coastalBias = node.lng < -123.5 ? 1 : 0;
    const precipitationMm = coastalBias ? 1.8 : 0.4;
    const rainProbPct = coastalBias ? 45 : 20;
    const windSpeedKmh = coastalBias ? 22 : 12;
    const windGustsKmh = coastalBias ? 36 : 20;
    const weatherCode = coastalBias ? 61 : 2;

    return {
      nodeId: node.id,
      temperatureC: 11.5,
      precipitationMm,
      rainProbPct,
      windSpeedKmh,
      windGustsKmh,
      weatherCode,
      condition: describeWeatherCode(weatherCode),
      source: 'fallback-baseline',
      fetchedAt: new Date().toISOString()
    };
  }

  async fetchNodeWeather(node) {
    const cached = this.getCached(node);
    if (cached) {
      return { ...cached, cached: true };
    }

    if (this.disableLive || typeof this.fetchImpl !== 'function') {
      const fb = this._deterministicFallback(node);
      this._setCache(node, fb);
      return { ...fb, cached: false };
    }

    const url = new URL('https://api.open-meteo.com/v1/forecast');
    url.searchParams.set('latitude', String(node.lat));
    url.searchParams.set('longitude', String(node.lng));
    url.searchParams.set(
      'current',
      'temperature_2m,precipitation,weather_code,wind_speed_10m,wind_gusts_10m'
    );
    url.searchParams.set('hourly', 'precipitation_probability');
    url.searchParams.set('forecast_days', '1');
    url.searchParams.set('timezone', 'UTC');

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);

    try {
      const res = await this.fetchImpl(url.toString(), { signal: controller.signal });
      if (!res.ok) {
        throw new Error(`Open-Meteo HTTP ${res.status}`);
      }
      const payload = await res.json();
      const cur = payload.current || {};
      const hourlyProbs = payload.hourly?.precipitation_probability || [];
      const rainProbPct = Number(hourlyProbs[0] ?? 0);
      const weatherCode = Number(cur.weather_code ?? 0);

      const result = {
        nodeId: node.id,
        temperatureC: Number(cur.temperature_2m ?? 12),
        precipitationMm: Number(cur.precipitation ?? 0),
        rainProbPct,
        windSpeedKmh: Number(cur.wind_speed_10m ?? 0),
        windGustsKmh: Number(cur.wind_gusts_10m ?? 0),
        weatherCode,
        condition: describeWeatherCode(weatherCode),
        source: 'open-meteo',
        fetchedAt: new Date().toISOString()
      };

      this._setCache(node, result);
      return { ...result, cached: false };
    } catch (err) {
      logger.warn('Open-Meteo fetch failed; using fallback weather', {
        nodeId: node.id,
        error: err.message
      });
      const fb = this._deterministicFallback(node);
      this._setCache(node, fb);
      return { ...fb, cached: false };
    } finally {
      clearTimeout(timer);
    }
  }

  async fetchAllNodes(nodes) {
    const results = await Promise.all(nodes.map((n) => this.fetchNodeWeather(n)));
    return results;
  }

  clearCache() {
    this.cache.clear();
  }
}
