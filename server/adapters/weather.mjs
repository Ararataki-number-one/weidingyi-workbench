const descriptions = {
  0: '晴', 1: '大部晴朗', 2: '多云', 3: '阴', 45: '雾', 48: '雾凇',
  51: '小毛毛雨', 53: '毛毛雨', 55: '强毛毛雨', 56: '冻毛毛雨', 57: '强冻毛毛雨',
  61: '小雨', 63: '中雨', 65: '大雨', 66: '冻雨', 67: '强冻雨',
  71: '小雪', 73: '中雪', 75: '大雪', 77: '米雪', 80: '阵雨', 81: '中阵雨',
  82: '强阵雨', 85: '阵雪', 86: '强阵雪', 95: '雷暴', 96: '雷暴伴冰雹', 99: '强雷暴伴冰雹',
};
const sky = code => ({ code: code ?? null, text: descriptions[code] || '未知' });
const offline = {
  available: false, offline: true, temperature: null, feelsLike: null, code: null, text: '天气暂不可用',
  humidity: null, windSpeed: null, precipitation: null, uv: null, sunrise: null, sunset: null,
  hourly: [], daily: [],
};

function coords(lat, lon) {
  return [lat, lon].every((v, i) => /^[-+]?(?:\d+\.?\d*|\.\d+)$/.test(v) && Math.abs(v) <= (i ? 180 : 90));
}

function format({ current: c, hourly: h, daily: d, timezone }) {
  if (!Number.isFinite(c?.temperature_2m) || !h?.time?.length || !d?.time?.length) throw Error('No weather');
  const start = h.time.findIndex(time => time >= c.time.slice(0, 13) + ':00');
  if (start < 0) throw Error('No matching hour');
  return {
    available: true, offline: false, timezone, time: c.time, ...sky(c.weather_code),
    temperature: c.temperature_2m, feelsLike: c.apparent_temperature ?? null,
    humidity: c.relative_humidity_2m ?? null, windSpeed: c.wind_speed_10m ?? null,
    precipitation: c.precipitation ?? null, uv: c.uv_index ?? h.uv_index?.[start] ?? null,
    sunrise: d.sunrise?.[0] ?? null, sunset: d.sunset?.[0] ?? null,
    hourly: h.time.slice(start, start + 6).map((time, offset) => {
      const i = offset + start;
      return { time, temperature: h.temperature_2m[i], ...sky(h.weather_code?.[i]),
        precipitation: h.precipitation?.[i] ?? null, uv: h.uv_index?.[i] ?? null,
        precipitationProbability: h.precipitation_probability?.[i] ?? null };
    }),
    daily: d.time.slice(0, 6).map((date, i) => ({
      date, min: d.temperature_2m_min[i], max: d.temperature_2m_max[i], ...sky(d.weather_code?.[i]),
      sunrise: d.sunrise?.[i], sunset: d.sunset?.[i], uv: d.uv_index_max?.[i],
    })),
  };
}

export function createWeatherAdapter({ mockFetch = fetch } = {}) {
  const cache = new Map(), pending = new Map();
  async function load(city, lat, lon) {
    const signal = AbortSignal.timeout(4000);
    async function get(url, params) {
      const response = await mockFetch(url + '?' + new URLSearchParams(params), { signal });
      if (!response.ok) throw Error('Weather unavailable');
      return response.json();
    }
    if (lat == null) {
      const geo = await get('https://geocoding-api.open-meteo.com/v1/search', {
        name: city, count: 1, language: 'zh', format: 'json',
      });
      const place = geo.results?.[0];
      if (!place || !coords(place.latitude, place.longitude)) throw Error('Unknown city');
      lat = place.latitude;
      lon = place.longitude;
    }
    const data = await get('https://api.open-meteo.com/v1/forecast', {
      latitude: lat, longitude: lon, timezone: 'auto', forecast_days: 6,
      current: 'temperature_2m,relative_humidity_2m,apparent_temperature,weather_code,precipitation,wind_speed_10m',
      hourly: 'temperature_2m,weather_code,precipitation_probability,precipitation,uv_index',
      daily: 'weather_code,temperature_2m_max,temperature_2m_min,sunrise,sunset,uv_index_max',
    });
    return { city, lat: Number(lat), lon: Number(lon), ...format(data) };
  }
  function weather({ city = '', lat, lon } = {}) {
    city = city.trim();
    if (lat === '') lat = undefined;
    if (lon === '') lon = undefined;
    if (city.length > 100 || ((lat != null || lon != null) && !coords(lat, lon)))
      throw Object.assign(new Error('Invalid city or coordinates'), { statusCode: 400 });
    if (!city && lat == null) [city, lat, lon] = ['北京', 39.9042, 116.4074];
    const key = JSON.stringify([city, lat, lon]);
    const hit = cache.get(key);
    if (hit?.until > Date.now()) return hit.value;
    if (pending.has(key)) return pending.get(key);
    const result = load(city, lat, lon).catch(() => ({ city, ...offline })).then(value => {
      if (cache.size >= 128) cache.delete(cache.keys().next().value);
      cache.set(key, { value, until: Date.now() + (value.available ? 900000 : 30000) });
      return value;
    }).finally(() => pending.delete(key));
    pending.set(key, result);
    return result;
  }
  return { weather };
}
