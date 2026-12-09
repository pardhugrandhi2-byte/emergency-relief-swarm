/**
 * Environment configuration with safe defaults for local dev, tests, and Cloud Run.
 */
export const env = {
  port: Number.parseInt(process.env.PORT || '8080', 10),
  nodeEnv: process.env.NODE_ENV || 'development',
  geminiApiKey: process.env.GEMINI_API_KEY || '',
  geminiModel: process.env.GEMINI_MODEL || 'gemini-2.5-flash',
  googleCloudProject: process.env.GOOGLE_CLOUD_PROJECT || '',
  firestoreDatabaseId: process.env.FIRESTORE_DATABASE_ID || '(default)',
  weatherCacheTtlMs: Number.parseInt(process.env.WEATHER_CACHE_TTL_MS || '600000', 10),
  simTickMs: Number.parseInt(process.env.SIM_TICK_MS || '2500', 10),
  corsOrigin: process.env.CORS_ORIGIN || '',
  adminApiKey: process.env.ADMIN_API_KEY || '',
  disableLiveWeather: process.env.DISABLE_LIVE_WEATHER === 'true',
  disableBackgroundLoops: process.env.DISABLE_BACKGROUND_LOOPS === 'true'
};
