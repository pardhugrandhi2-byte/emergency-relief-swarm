import { haversineKm } from '../utils/geo.js';

/**
 * SupplyAgent: evaluates warehouse stock, distance, and reliability;
 * supports splitting large requests across multiple suppliers and reserves stock transactionally.
 */
export class SupplyAgent {
  constructor({ repo, bus }) {
    this.name = 'SupplyAgent';
    this.repo = repo;
    this.bus = bus;
    this.status = 'Monitoring warehouse inventory';
  }

  /**
   * Allocate `quantity` of `item` for `targetNodeId`, splitting across suppliers if needed.
   * Uses transactional repo.reserveSupplierStock so concurrent requests cannot double-allocate.
   */
  async allocate({ item, quantity, targetNodeId, orderId }) {
    this.status = `Sourcing ${quantity} ${item}`;
    const [suppliers, nodes] = await Promise.all([
      this.repo.getAll('suppliers'),
      this.repo.getAll('nodes')
    ]);

    const nodeMap = new Map(nodes.map((n) => [n.id, n]));
    const targetNode = nodeMap.get(targetNodeId);

    const ranked = suppliers
      .map((s) => {
        const available = s.inventory?.[item] ?? 0;
        const supNode = nodeMap.get(s.nodeId);
        const distKm =
          supNode && targetNode ? Math.max(1, haversineKm(supNode, targetNode)) : 80;
        const score =
          (available > 0 ? 100 : -1000) +
          (s.reliability || 0.9) * 40 -
          distKm * 0.35 +
          (available >= quantity ? 25 : 0);
        return { supplier: s, available, distKm, score };
      })
      .filter((entry) => entry.available > 0)
      .sort((a, b) => b.score - a.score);

    const totalAvailable = ranked.reduce((acc, r) => acc + r.available, 0);
    if (totalAvailable <= 0) {
      this.status = `Out of stock for ${item}`;
      await this.bus.recordAgentActivity({
        agent: this.name,
        action: 'ALLOCATION_FAILED',
        detail: `No warehouse stock available for ${quantity} ${item}.`,
        orderId,
        severity: 'WARNING'
      });
      return { ok: false, reason: 'OUT_OF_STOCK', allocations: [], remainingUnfilled: quantity };
    }

    let remaining = quantity;
    const allocations = [];

    for (const candidate of ranked) {
      if (remaining <= 0) break;
      const res = await this.repo.reserveSupplierStock(
        candidate.supplier.id,
        item,
        remaining
      );
      if (res.ok && res.reserved > 0) {
        allocations.push({
          supplierId: candidate.supplier.id,
          supplierName: candidate.supplier.name,
          nodeId: candidate.supplier.nodeId,
          quantity: res.reserved,
          distanceKm: Math.round(candidate.distKm)
        });
        remaining -= res.reserved;
      }
    }

    if (allocations.length === 0) {
      return { ok: false, reason: 'RESERVATION_CONFLICT', allocations: [], remainingUnfilled: quantity };
    }

    const allocatedQty = quantity - remaining;
    const splitSummary = allocations.map((a) => `${a.quantity} from ${a.supplierName}`).join(' + ');

    this.status = allocations.length > 1 ? `Split order across ${allocations.length} depots` : 'Stock reserved';

    await this.bus.recordAgentActivity({
      agent: this.name,
      action: allocations.length > 1 ? 'SPLIT_STOCK_RESERVED' : 'STOCK_RESERVED',
      detail: `Reserved ${allocatedQty}/${quantity} ${item} (${splitSummary}).`,
      orderId
    });

    this.bus.emit('supply:reserved', { orderId, item, allocations, remainingUnfilled: remaining });

    return {
      ok: true,
      allocations,
      allocatedQty,
      remainingUnfilled: remaining,
      isSplit: allocations.length > 1
    };
  }

  async rollbackAllocations(allocations, item, orderId) {
    for (const alloc of allocations || []) {
      await this.repo.releaseSupplierStock(alloc.supplierId, item, alloc.quantity);
    }
    await this.bus.recordAgentActivity({
      agent: this.name,
      action: 'STOCK_RELEASED',
      detail: `Released reserved ${item} back to warehouse stock.`,
      orderId
    });
  }
}
