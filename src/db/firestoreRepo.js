import { Firestore } from '@google-cloud/firestore';
import {
  SCENARIOS,
  createInitialCamps,
  createInitialEdges,
  createInitialNodes,
  createInitialSuppliers,
  createInitialVehicles
} from '../config/world.js';
import { logger } from '../utils/logger.js';

/**
 * Google Cloud Firestore repository with transactional stock reservations.
 * Activated automatically when GOOGLE_CLOUD_PROJECT is configured.
 */
export class FirestoreRepo {
  constructor({ projectId, databaseId = '(default)' }) {
    this.mode = 'firestore';
    this.db = new Firestore({
      projectId,
      databaseId
    });
  }

  async ensureSeeded() {
    const simDoc = await this.db.collection('meta').doc('simulation').get();
    if (!simDoc.exists) {
      await this.resetWorld();
    }
  }

  async resetWorld() {
    const batch = this.db.batch();

    const clearCollection = async (name) => {
      const snap = await this.db.collection(name).get();
      for (const doc of snap.docs) {
        batch.delete(doc.ref);
      }
    };

    await Promise.all([
      clearCollection('nodes'),
      clearCollection('edges'),
      clearCollection('suppliers'),
      clearCollection('vehicles'),
      clearCollection('camps'),
      clearCollection('orders'),
      clearCollection('alerts'),
      clearCollection('agent_log'),
      clearCollection('reports')
    ]);

    const seedSet = (name, items) => {
      for (const item of items) {
        batch.set(this.db.collection(name).doc(item.id), item);
      }
    };

    seedSet('nodes', createInitialNodes());
    seedSet('edges', createInitialEdges());
    seedSet('suppliers', createInitialSuppliers());
    seedSet('vehicles', createInitialVehicles());
    seedSet('camps', createInitialCamps());

    const simState = {
      id: 'simulation',
      scenario: SCENARIOS.NORMAL,
      simSpeed: 1,
      paused: false,
      demoRunning: false,
      language: 'en',
      updatedAt: new Date().toISOString()
    };
    batch.set(this.db.collection('meta').doc('simulation'), simState);
    await batch.commit();
    logger.info('Firestore world seeded', { mode: this.mode });
    return simState;
  }

  async getAll(collectionName) {
    const snap = await this.db.collection(collectionName).get();
    return snap.docs.map((d) => d.data());
  }

  async getById(collectionName, id) {
    const snap = await this.db.collection(collectionName).doc(id).get();
    return snap.exists ? snap.data() : null;
  }

  async upsert(collectionName, doc) {
    await this.db.collection(collectionName).doc(doc.id).set(doc);
    return doc;
  }

  async update(collectionName, id, patch) {
    const ref = this.db.collection(collectionName).doc(id);
    const snap = await ref.get();
    if (!snap.exists) return null;
    await ref.update(patch);
    const updated = await ref.get();
    return updated.data();
  }

  async getSimulationState() {
    return this.getById('meta', 'simulation');
  }

  async updateSimulationState(patch) {
    const nextPatch = { ...patch, updatedAt: new Date().toISOString() };
    await this.db.collection('meta').doc('simulation').set(nextPatch, { merge: true });
    return this.getSimulationState();
  }

  async reserveSupplierStock(supplierId, item, quantity) {
    const ref = this.db.collection('suppliers').doc(supplierId);
    return this.db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      if (!snap.exists) {
        return { ok: false, reason: 'SUPPLIER_NOT_FOUND', reserved: 0 };
      }
      const supplier = snap.data();
      const available = supplier.inventory?.[item] ?? 0;
      if (available <= 0 || quantity <= 0) {
        return { ok: false, reason: 'INSUFFICIENT_STOCK', reserved: 0, available };
      }
      const toReserve = Math.min(available, quantity);
      const nextInventory = { ...supplier.inventory, [item]: available - toReserve };
      const nextReserved = {
        ...supplier.reserved,
        [item]: (supplier.reserved?.[item] ?? 0) + toReserve
      };
      tx.update(ref, { inventory: nextInventory, reserved: nextReserved });
      return {
        ok: true,
        reserved: toReserve,
        remainingAvailable: nextInventory[item],
        supplier: { ...supplier, inventory: nextInventory, reserved: nextReserved }
      };
    });
  }

  async releaseSupplierStock(supplierId, item, quantity) {
    if (quantity <= 0) return null;
    const ref = this.db.collection('suppliers').doc(supplierId);
    return this.db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      if (!snap.exists) return null;
      const supplier = snap.data();
      const currentReserved = supplier.reserved?.[item] ?? 0;
      const releaseAmt = Math.min(currentReserved, quantity);
      const nextReserved = { ...supplier.reserved, [item]: currentReserved - releaseAmt };
      const nextInventory = {
        ...supplier.inventory,
        [item]: (supplier.inventory?.[item] ?? 0) + releaseAmt
      };
      tx.update(ref, { inventory: nextInventory, reserved: nextReserved });
      return { ...supplier, inventory: nextInventory, reserved: nextReserved };
    });
  }

  async commitDelivery(supplierAllocations, campId, item, quantity) {
    return this.db.runTransaction(async (tx) => {
      const supSnaps = [];
      for (const alloc of supplierAllocations) {
        const ref = this.db.collection('suppliers').doc(alloc.supplierId);
        const snap = await tx.get(ref);
        if (snap.exists) supSnaps.push({ ref, alloc, data: snap.data() });
      }
      const campRef = this.db.collection('camps').doc(campId);
      const campSnap = await tx.get(campRef);

      for (const { ref, alloc, data } of supSnaps) {
        const res = data.reserved?.[item] ?? 0;
        tx.update(ref, {
          [`reserved.${item}`]: Math.max(0, res - alloc.quantity)
        });
      }

      if (campSnap.exists) {
        const camp = campSnap.data();
        const deliveredTotals = {
          ...camp.deliveredTotals,
          [item]: (camp.deliveredTotals?.[item] ?? 0) + quantity
        };
        const needs = (camp.needs || [])
          .map((n) => (n.item === item ? { ...n, quantity: Math.max(0, n.quantity - quantity) } : n))
          .filter((n) => n.quantity > 0);
        tx.update(campRef, { deliveredTotals, needs });
        return { ...camp, deliveredTotals, needs };
      }
      return null;
    });
  }

  async appendAgentLog(entry) {
    await this.db.collection('agent_log').doc(entry.id).set(entry);
    return entry;
  }

  async getAgentLogs(limit = 80, orderId = null) {
    let query = this.db.collection('agent_log');
    if (orderId) {
      query = query.where('orderId', '==', orderId);
    }
    const snap = await query.orderBy('timestamp', 'desc').limit(limit).get();
    return snap.docs.map((d) => d.data());
  }

  async addAlert(alert) {
    await this.db.collection('alerts').doc(alert.id).set(alert);
    return alert;
  }

  async getAlerts(limit = 30) {
    const snap = await this.db
      .collection('alerts')
      .orderBy('timestamp', 'desc')
      .limit(limit)
      .get();
    return snap.docs.map((d) => d.data());
  }

  async addReport(report) {
    await this.db.collection('reports').doc(report.id).set(report);
    return report;
  }

  async getReports(limit = 10) {
    const snap = await this.db
      .collection('reports')
      .orderBy('timestamp', 'desc')
      .limit(limit)
      .get();
    return snap.docs.map((d) => d.data());
  }
}
