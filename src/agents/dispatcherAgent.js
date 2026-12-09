import crypto from 'node:crypto';
import {
  ITEM_PRIORITY,
  ORDER_STATUS,
  URGENCY_WEIGHT
} from '../config/world.js';

/**
 * DispatcherAgent: autonomous order coordinator.
 * Prioritizes requests (medicine > water > food > blankets > fuel), coordinates
 * SupplyAgent + FleetAgent + RoutePlannerAgent, handles split orders, and
 * reroutes or holds active deliveries when hazards change mid-route.
 */
export class DispatcherAgent {
  constructor({ repo, supplyAgent, fleetAgent, routePlanner, bus }) {
    this.name = 'DispatcherAgent';
    this.repo = repo;
    this.supplyAgent = supplyAgent;
    this.fleetAgent = fleetAgent;
    this.routePlanner = routePlanner;
    this.bus = bus;
    this.status = 'Standing by for relief requests';
    this._reroutingOrders = new Set();
  }

  computePriorityScore(item, urgency) {
    return (ITEM_PRIORITY[item] ?? 1) * 10 + (URGENCY_WEIGHT[urgency] ?? 1);
  }

  _timelineEvent(agent, status, detail) {
    return {
      agent,
      status,
      detail,
      timestamp: new Date().toISOString()
    };
  }

  async createAndDispatchOrder({ campId, item, quantity, urgency, splitFromOrderId = null }) {
    const camp = await this.repo.getById('camps', campId);
    if (!camp) {
      const error = new Error(`Unknown camp: ${campId}`);
      error.status = 404;
      error.code = 'NOT_FOUND';
      error.expose = true;
      throw error;
    }

    const orderId = `ord-${crypto.randomUUID().slice(0, 8)}`;
    const priorityScore = this.computePriorityScore(item, urgency);
    const now = new Date().toISOString();

    let order = {
      id: orderId,
      campId: camp.id,
      campName: camp.name,
      campNodeId: camp.nodeId,
      item,
      quantity,
      requestedQuantity: quantity,
      unfilledQuantity: 0,
      urgency,
      priorityScore,
      status: ORDER_STATUS.REQUESTED,
      allocations: [],
      vehicleId: null,
      vehicleName: null,
      route: null,
      fastestRoute: null,
      routeExplanation: '',
      splitFromOrderId,
      childOrderIds: [],
      timeline: [
        this._timelineEvent(
          this.name,
          ORDER_STATUS.REQUESTED,
          `Received ${urgency.toUpperCase()} request for ${quantity} ${item} at ${camp.name} (priority ${priorityScore}).`
        )
      ],
      createdAt: now,
      updatedAt: now
    };

    await this.repo.upsert('orders', order);
    this.bus.emit('order:updated', order);
    await this.bus.recordAgentActivity({
      agent: this.name,
      action: 'ORDER_REQUESTED',
      detail: `Prioritized ${urgency} request for ${quantity} ${item} -> ${camp.name}.`,
      orderId
    });

    // Step 1: Reserve stock via SupplyAgent (supports split across warehouses)
    const supplyResult = await this.supplyAgent.allocate({
      item,
      quantity,
      targetNodeId: camp.nodeId,
      orderId
    });

    if (!supplyResult.ok) {
      order = await this._failOrHoldOrder(
        order,
        ORDER_STATUS.FAILED,
        `SupplyAgent could not reserve ${item}: ${supplyResult.reason}.`
      );
      return { order, childOrders: [] };
    }

    const [primaryAlloc, ...extraAllocs] = supplyResult.allocations;
    order.allocations = [primaryAlloc];
    order.quantity = primaryAlloc.quantity;
    order.unfilledQuantity = supplyResult.remainingUnfilled;
    order.status = ORDER_STATUS.PLANNED;
    order.timeline.push(
      this._timelineEvent(
        this.supplyAgent.name,
        ORDER_STATUS.PLANNED,
        `Reserved ${primaryAlloc.quantity} ${item} at ${primaryAlloc.supplierName}.` +
          (extraAllocs.length > 0
            ? ` Split remaining ${supplyResult.allocatedQty - primaryAlloc.quantity} ${item} across ${extraAllocs.length} additional depot(s).`
            : '')
      )
    );
    if (supplyResult.remainingUnfilled > 0) {
      order.timeline.push(
        this._timelineEvent(
          this.supplyAgent.name,
          ORDER_STATUS.PLANNED,
          `Partial fulfillment: ${supplyResult.allocatedQty} of ${order.requestedQuantity} requested ${item} reserved; ${supplyResult.remainingUnfilled} could not be sourced.`
        )
      );
    }
    await this.repo.upsert('orders', order);

    // Spawn coordinated child leg orders for split allocations
    const childOrders = [];
    for (const extra of extraAllocs) {
      const childOrder = await this._createSplitLegOrder({
        camp,
        item,
        allocation: extra,
        urgency,
        priorityScore,
        parentOrderId: order.id
      });
      order.childOrderIds.push(childOrder.id);
      childOrders.push(childOrder);
    }

    // Dispatch primary leg
    order = await this._planAndDispatchSingleLeg(order, primaryAlloc);

    // Dispatch split legs (sorted by priority)
    for (let i = 0; i < childOrders.length; i++) {
      childOrders[i] = await this._planAndDispatchSingleLeg(childOrders[i], extraAllocs[i]);
    }

    this.status = `Coordinating ${order.status} -> ${camp.name}`;
    return { order, childOrders };
  }

  async _createSplitLegOrder({ camp, item, allocation, urgency, priorityScore, parentOrderId }) {
    const id = `ord-${crypto.randomUUID().slice(0, 8)}`;
    const now = new Date().toISOString();
    const child = {
      id,
      campId: camp.id,
      campName: camp.name,
      campNodeId: camp.nodeId,
      item,
      quantity: allocation.quantity,
      requestedQuantity: allocation.quantity,
      unfilledQuantity: 0,
      urgency,
      priorityScore,
      status: ORDER_STATUS.PLANNED,
      allocations: [allocation],
      vehicleId: null,
      vehicleName: null,
      route: null,
      fastestRoute: null,
      routeExplanation: '',
      splitFromOrderId: parentOrderId,
      childOrderIds: [],
      timeline: [
        this._timelineEvent(
          this.supplyAgent.name,
          ORDER_STATUS.PLANNED,
          `Split leg created from ${parentOrderId}: ${allocation.quantity} ${item} at ${allocation.supplierName}.`
        )
      ],
      createdAt: now,
      updatedAt: now
    };
    await this.repo.upsert('orders', child);
    this.bus.emit('order:updated', child);
    return child;
  }

  async _planAndDispatchSingleLeg(order, allocation) {
    const [nodes, edges] = await Promise.all([
      this.repo.getAll('nodes'),
      this.repo.getAll('edges')
    ]);

    const selection = await this.fleetAgent.selectVehicle({
      supplierNodeId: allocation.nodeId,
      campNodeId: order.campNodeId,
      quantity: order.quantity,
      item: order.item,
      nodes,
      edges,
      routePlanner: this.routePlanner,
      orderId: order.id
    });

    if (!selection.ok) {
      const holdReason =
        selection.reason === 'NO_IDLE_VEHICLES'
          ? 'All fleet vehicles are currently busy; queued for next available unit.'
          : 'No passable safe corridor available under current weather closures.';
      return this._failOrHoldOrder(order, ORDER_STATUS.HELD, holdReason);
    }

    const { vehicle, approach, delivery } = selection;
    // Combine approach (vehicle -> supplier) + delivery (supplier -> camp) cleanly
    const combinedNodes =
      approach.safest.pathNodes.length > 1
        ? [...approach.safest.pathNodes.slice(0, -1), ...delivery.safest.pathNodes]
        : [...delivery.safest.pathNodes];
    const combinedEdges = [...approach.safest.pathEdges, ...delivery.safest.pathEdges];

    const fullRoute = {
      pathNodes: combinedNodes,
      pathEdges: combinedEdges,
      totalDistanceKm: approach.safest.totalDistanceKm + delivery.safest.totalDistanceKm,
      estimatedMinutes: approach.safest.estimatedMinutes + delivery.safest.estimatedMinutes,
      maxHazard: Math.max(approach.safest.maxHazard, delivery.safest.maxHazard),
      avgHazard: delivery.safest.avgHazard,
      pickupNodeId: allocation.nodeId,
      targetNodeId: order.campNodeId
    };

    order.vehicleId = vehicle.id;
    order.vehicleName = vehicle.name;
    order.route = fullRoute;
    order.fastestRoute = delivery.fastest;
    order.routeExplanation = delivery.explanation;
    order.status = ORDER_STATUS.DISPATCHED;
    order.updatedAt = new Date().toISOString();
    order.timeline.push(
      this._timelineEvent(
        this.routePlanner.name,
        ORDER_STATUS.DISPATCHED,
        `Dispatched ${vehicle.name} via ${fullRoute.totalDistanceKm} km corridor. ${delivery.explanation}`
      )
    );
    order.status = ORDER_STATUS.IN_TRANSIT;
    order.timeline.push(
      this._timelineEvent(
        this.name,
        ORDER_STATUS.IN_TRANSIT,
        `${vehicle.name} departed for ${order.campName} carrying ${order.quantity} ${order.item}.`
      )
    );

    await this.repo.upsert('orders', order);
    await this.fleetAgent.dispatchVehicle(vehicle, fullRoute, order.id);

    await this.bus.recordAgentActivity({
      agent: this.name,
      action: 'ORDER_DISPATCHED',
      detail: `Dispatched ${vehicle.name} (${fullRoute.totalDistanceKm} km, ETA ~${fullRoute.estimatedMinutes} min) -> ${order.campName}.`,
      orderId: order.id
    });

    this.bus.emit('order:updated', order);
    return order;
  }

  async _failOrHoldOrder(order, status, reason) {
    order.status = status;
    order.updatedAt = new Date().toISOString();
    order.timeline.push(this._timelineEvent(this.name, status, reason));
    await this.repo.upsert('orders', order);

    if (status === ORDER_STATUS.FAILED && order.allocations?.length) {
      await this.supplyAgent.rollbackAllocations(order.allocations, order.item, order.id);
    }

    await this.bus.recordAgentActivity({
      agent: this.name,
      action: `ORDER_${status}`,
      detail: reason,
      orderId: order.id,
      severity: 'WARNING'
    });

    const alert = {
      id: `alert-${crypto.randomUUID().slice(0, 8)}`,
      severity: 'warning',
      source: this.name,
      orderId: order.id,
      message: `Order ${order.id} (${order.quantity} ${order.item} -> ${order.campName}) ${status}: ${reason}`,
      timestamp: new Date().toISOString()
    };
    await this.repo.addAlert(alert);
    this.bus.emit('alert:created', alert);
    this.bus.emit('order:updated', order);
    return order;
  }

  async handleRerouteRequest({ vehicle, orderId, fromNodeId, reason }) {
    if (!orderId || this._reroutingOrders.has(orderId)) return;
    this._reroutingOrders.add(orderId);

    try {
      const order = await this.repo.getById('orders', orderId);
      if (!order || order.status === ORDER_STATUS.DELIVERED || order.status === ORDER_STATUS.FAILED) {
        return;
      }

      const [nodes, edges] = await Promise.all([
        this.repo.getAll('nodes'),
        this.repo.getAll('edges')
      ]);

      const replan = await this.routePlanner.planRoutes({
        fromNodeId,
        toNodeId: order.campNodeId,
        nodes,
        edges,
        vehicleType: vehicle.type,
        speedKmh: vehicle.speedKmh,
        orderId: order.id
      });

      if (replan.reachable) {
        const nextRoute = {
          ...replan.safest,
          pickupNodeId: order.route?.pickupNodeId || fromNodeId,
          targetNodeId: order.campNodeId
        };
        order.status = ORDER_STATUS.REROUTED;
        order.route = nextRoute;
        order.fastestRoute = replan.fastest;
        order.routeExplanation = replan.explanation;
        order.updatedAt = new Date().toISOString();
        order.timeline.push(
          this._timelineEvent(
            this.name,
            ORDER_STATUS.REROUTED,
            `Mid-route reroute triggered (${reason}). New safest corridor: ${nextRoute.totalDistanceKm} km. ${replan.explanation}`
          )
        );
        await this.repo.upsert('orders', order);
        await this.fleetAgent.dispatchVehicle(vehicle, nextRoute, order.id);

        await this.bus.recordAgentActivity({
          agent: this.name,
          action: 'MID_ROUTE_REROUTED',
          detail: `Rerouted ${vehicle.name} mid-transit (${reason}) -> new path ${nextRoute.totalDistanceKm} km.`,
          orderId: order.id,
          severity: 'WARNING'
        });

        const alert = {
          id: `alert-${crypto.randomUUID().slice(0, 8)}`,
          severity: 'info',
          source: this.name,
          orderId: order.id,
          message: `Autonomous reroute: ${vehicle.name} diverted safely around ${reason} for ${order.campName}.`,
          timestamp: new Date().toISOString()
        };
        await this.repo.addAlert(alert);
        this.bus.emit('alert:created', alert);
        this.bus.emit('order:updated', order);
      } else {
        await this.fleetAgent.holdVehicle(vehicle.id, reason, order.id);
        await this._failOrHoldOrder(
          order,
          ORDER_STATUS.HELD,
          `No safe detour from ${fromNodeId} after ${reason}; vehicle held.`
        );
      }
    } finally {
      this._reroutingOrders.delete(orderId);
    }
  }

  async handleVehicleArrived({ vehicle, orderId }) {
    if (!orderId) return;
    const order = await this.repo.getById('orders', orderId);
    if (!order || order.status === ORDER_STATUS.DELIVERED) return;

    await this.repo.commitDelivery(order.allocations || [], order.campId, order.item, order.quantity);

    order.status = ORDER_STATUS.DELIVERED;
    order.updatedAt = new Date().toISOString();
    order.deliveredAt = order.updatedAt;
    order.timeline.push(
      this._timelineEvent(
        this.name,
        ORDER_STATUS.DELIVERED,
        `${vehicle.name} delivered ${order.quantity} ${order.item} to ${order.campName}.`
      )
    );
    await this.repo.upsert('orders', order);

    await this.bus.recordAgentActivity({
      agent: this.name,
      action: 'ORDER_DELIVERED',
      detail: `Completed delivery of ${order.quantity} ${order.item} to ${order.campName} via ${vehicle.name}.`,
      orderId: order.id
    });

    this.bus.emit('order:updated', order);
    const updatedCamp = await this.repo.getById('camps', order.campId);
    if (updatedCamp) this.bus.emit('camp:updated', updatedCamp);

    // Retry any HELD orders now that a vehicle is free
    await this.retryHeldOrders();
  }

  async retryHeldOrders() {
    const orders = await this.repo.getAll('orders');
    const held = orders
      .filter((o) => o.status === ORDER_STATUS.HELD)
      .sort((a, b) => (b.priorityScore ?? 0) - (a.priorityScore ?? 0));

    for (const order of held) {
      const alloc = order.allocations?.[0];
      if (!alloc) continue;
      if (order.vehicleId) {
        // Release prior held vehicle back to IDLE so it can re-evaluate
        await this.repo.update('vehicles', order.vehicleId, {
          status: 'IDLE',
          assignedOrderId: null,
          route: null
        });
      }
      await this._planAndDispatchSingleLeg(order, alloc);
    }
  }
}
