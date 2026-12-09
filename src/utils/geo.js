const EARTH_RADIUS_KM = 6371;

export function toRad(deg) {
  return (deg * Math.PI) / 180;
}

export function haversineKm(a, b) {
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const lat1 = toRad(a.lat);
  const lat2 = toRad(b.lat);

  const sinDLat = Math.sin(dLat / 2);
  const sinDLng = Math.sin(dLng / 2);
  const h = sinDLat * sinDLat + Math.cos(lat1) * Math.cos(lat2) * sinDLng * sinDLng;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(h)));
}

export function interpolateCoord(from, to, t) {
  const clamped = Math.max(0, Math.min(1, t));
  return {
    lat: Number((from.lat + (to.lat - from.lat) * clamped).toFixed(5)),
    lng: Number((from.lng + (to.lng - from.lng) * clamped).toFixed(5))
  };
}

export function describeWeatherCode(code) {
  if (code === 0) return 'Clear sky';
  if (code <= 3) return 'Partly cloudy';
  if (code <= 48) return 'Fog / low visibility';
  if (code <= 57) return 'Drizzle';
  if (code <= 67) return 'Rain';
  if (code <= 77) return 'Snow / sleet';
  if (code <= 82) return 'Heavy rain showers';
  if (code <= 99) return 'Thunderstorm';
  return 'Mixed conditions';
}
