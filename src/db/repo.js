import { env } from '../config/env.js';
import { logger } from '../utils/logger.js';
import { FirestoreRepo } from './firestoreRepo.js';
import { InMemoryRepo } from './inMemoryRepo.js';

/**
 * Create the appropriate repository implementation.
 * Falls back to InMemoryRepo when GOOGLE_CLOUD_PROJECT is unset or Firestore init fails.
 */
export async function createRepository({ forceMemory = false } = {}) {
  if (!forceMemory && env.googleCloudProject) {
    try {
      const repo = new FirestoreRepo({
        projectId: env.googleCloudProject,
        databaseId: env.firestoreDatabaseId
      });
      await repo.ensureSeeded();
      logger.info('Database initialized using Firestore', {
        projectId: env.googleCloudProject
      });
      return repo;
    } catch (err) {
      logger.warn('Firestore initialization failed; falling back to InMemoryRepo', {
        error: err.message
      });
    }
  }

  const mem = new InMemoryRepo();
  logger.info('Database initialized using InMemoryRepo');
  return mem;
}
