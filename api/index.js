import { createApp } from '../src/server.js';

process.env.DISABLE_BACKGROUND_LOOPS = 'true';

let appPromise;

export default async function handler(req, res) {
  appPromise ||= createApp({
    forceMemory: !process.env.GOOGLE_CLOUD_PROJECT,
    disableBackgroundLoops: true
  });
  const app = await appPromise;
  return app(req, res);
}
