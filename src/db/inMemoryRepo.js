import {
  SCENARIOS,
  createInitialCamps,
  createInitialEdges,
  createInitialNodes,
  createInitialSuppliers,
  createInitialVehicles
} from '../config/world.js';

function deepClone(obj) {
  return structuredClone(obj);
}

/**
 * In-memory repository implementing the same async contract as FirestoreRepo.
 * Used automatically when GOOGLE_CLOUD_PROJECT is unset (local dev & automated tests).
 */
export class InMemoryRepo {
  constructor() {
    this.mode = 'memory';
    this.collections = new Map();
    this.seedWorld();
  }

  _col(name) {
    if (!this.collections.has(name)) {
      this.collections.set(name, new Map());
    }
    return this.collections.get(name);
  }

  seedWorld() {
    this.collections.clear();
    const putAll = (colName, items) => {
      const col = this._col(colName);
      for (const item of items) {
        col.set(item.id, deepClone(item));
      }
    };

    putAll('nodes', createInitialNodes());
    putAll('edges', createInitialEdges());
    putAll('suppliers', createInitialSuppliers());
    putAll('vehicles', createInitialVehicles());
    putAll('camps', createInitialCamps());

    this._col('meta').set('simulation', {
      id: 'simulation',
      scenario: SCENARIOS.NORMAL,
      simSpeed: 1,
      paused: false,
      demoRunning: false,
      language: 'en',
      updatedAt: new Date().toISOString()
    });
  }

  async resetWorld() {
    this.seedWorld();
    return this.getSimulationState();
  }

  async getAll(collectionName) {
    const col = this._col(collectionName);
    return Array.from(col.values(), (v) => deepClone(v));
  }

  async getById(collectionName, id) {
    const item = this._col(collectionName).get(id);
    return item ? deepClone(item) : null;
  }

  async upsert(collectionName, doc) {
    if (!doc || !doc.id) {
      throw new Error(`Document in ${collectionName} must have an id`);
    }
    this._col(collectionName).set(doc.id, deepClone(doc));
    return deepClone(doc);
  }

  async update(collectionName, id, patch) {
    const col = this._col(collectionName);
    const existing = col.get(id);
    if (!existing) return null;
    const updated = { ...existing, ...deepClone(patch) };
    col.set(id, updated);
    return deepClone(updated);
  }

  async getSimulationState() {
    return this.getById('meta', 'simulation');
  }

  async updateSimulationState(patch) {
    const current = await this.getSimulationState();
    const next = {
      ...current,
      ...patch,
      updatedAt: new Date().toISOString()
    };
    await this.upsert('meta', next);
    return next;
  }

  /**
   * Atomically reserve inventory from a supplier so concurrent requests cannot double-allocate.
   */
  async reserveSupplierStock(supplierId, item, quantity) {
    const col = this._col('suppliers');
    const supplier = col.get(supplierId);
    if (!supplier) {
      return { ok: false, reason: 'SUPPLIER_NOT_FOUND', reserved: 0 };
    }
    const available = supplier.inventory[item] ?? 0;
    if (available <= 0 || quantity <= 0) {
      return { ok: false, reason: 'INSUFFICIENT_STOCK', reserved: 0, available };
    }
    const toReserve = Math.min(available, quantity);
    supplier.inventory[item] = available - toReserve;
    supplier.reserved[item] = (supplier.reserved[item] ?? 0) + toReserve;
    col.set(supplierId, supplier);
    return {
      ok: true,
      reserved: toReserve,
      remainingAvailable: supplier.inventory[item],
      supplier: deepClone(supplier)
    };
  }

  /**
   * Release reserved stock back to available inventory (e.g. if order fails before dispatch).
   */
  async releaseSupplierStock(supplierId, item, quantity) {
    const col = this._col('suppliers');
    const supplier = col.get(supplierId);
    if (!supplier || quantity <= 0) return null;
    const currentReserved = supplier.reserved[item] ?? 0;
    const releaseAmt = Math.min(currentReserved, quantity);
    supplier.reserved[item] = currentReserved - releaseAmt;
    supplier.inventory[item] = (supplier.inventory[item] ?? 0) + releaseAmt;
    col.set(supplierId, supplier);
    return deepClone(supplier);
  }

  /**
   * Finalize consumption of reserved stock and credit delivered amount to the camp.
   */
  async commitDelivery(supplierAllocations, campId, item, quantity) {
    const supCol = this._col('suppliers');
    for (const alloc of supplierAllocations) {
      const supplier = supCol.get(alloc.supplierId);
      if (supplier) {
        const res = supplier.reserved[item] ?? 0;
        supplier.reserved[item] = Math.max(0, res - alloc.quantity);
        supCol.set(alloc.supplierId, supplier);
      }
    }

    const campCol = this._col('camps');
    const camp = campCol.get(campId);
    if (camp) {
      camp.deliveredTotals[item] = (camp.deliveredTotals[item] ?? 0) + quantity;
      const need = camp.needs.find((n) => n.item === item);
      if (need) {
        need.quantity = Math.max(0, need.quantity - quantity);
      }
      camp.needs = camp.needs.filter((n) => n.quantity > 0);
      campCol.set(campId, camp);
      return deepClone(camp);
    }
    return null;
  }

  async appendAgentLog(entry) {
    const col = this._col('agent_log');
    col.set(entry.id, deepClone(entry));
    if (col.size > 400) {
      const oldestKey = col.keys().next().value;
      col.delete(oldestKey);
    }
    return deepClone(entry);
  }

  async getAgentLogs(limit = 80, orderId = null) {
    let logs = Array.from(this._col('agent_log').values());
    if (orderId) {
      logs = logs.filter((l) => l.orderId === orderId);
    }
    logs.sort((a, b) => (a.timestamp < b.timestamp ? 1 : -1));
    return logs.slice(0, limit).map((l) => deepClone(l));
  }

  async addAlert(alert) {
    const col = this._col('alerts');
    col.set(alert.id, deepClone(alert));
    if (col.size > 120) {
      const oldestKey = col.keys().next().value;
      col.delete(oldestKey);
    }
    return deepClone(alert);
  }

  async getAlerts(limit = 30) {
    const alerts = Array.from(this._col('alerts').values());
    alerts.sort((a, b) => (a.timestamp < b.timestamp ? 1 : -1));
    return alerts.slice(0, limit).map((a) => deepClone(a));
  }

  async addReport(report) {
    const col = this._col('reports');
    col.set(report.id, deepClone(report));
    if (col.size > 30) {
      const oldestKey = col.keys().next().value;
      col.delete(oldestKey);
    }
    return deepClone(report);
  }

  async getReports(limit = 10) {
    const reports = Array.from(this._col('reports').values());
    reports.sort((a, b) => (a.timestamp < b.timestamp ? 1 : -1));
    return reports.slice(0, limit).map((r) => deepClone(r));
  }
}
