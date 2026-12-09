import { GoogleGenAI } from '@google/genai';
import { env } from '../config/env.js';
import { logger } from '../utils/logger.js';

/**
 * Thin Gemini wrapper via @google/genai with automatic deterministic fallback
 * when GEMINI_API_KEY is unset or an upstream request fails/times out.
 */
export class GeminiClient {
  constructor({ apiKey = env.geminiApiKey, model = env.geminiModel } = {}) {
    this.apiKey = apiKey;
    this.model = model;
    this.client = apiKey ? new GoogleGenAI({ apiKey }) : null;
  }

  get isConfigured() {
    return Boolean(this.client);
  }

  async generateText(prompt, fallbackFn, { timeoutMs = 8000 } = {}) {
    if (!this.client) {
      return { text: fallbackFn(), source: 'deterministic-fallback' };
    }

    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const response = await Promise.race([
          this.client.models.generateContent({
            model: this.model,
            contents: prompt
          }),
          new Promise((_, reject) =>
            controller.signal.addEventListener('abort', () =>
              reject(new Error('Gemini request timed out'))
            )
          )
        ]);
        const text = response?.text?.trim();
        if (text) {
          return { text, source: 'gemini' };
        }
      } finally {
        clearTimeout(timer);
      }
    } catch (err) {
      logger.warn('Gemini generation failed; using deterministic fallback', {
        error: err.message,
        model: this.model
      });
    }

    return { text: fallbackFn(), source: 'deterministic-fallback' };
  }
}
