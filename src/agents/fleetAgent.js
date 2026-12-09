import { interpolateCoord } from '../utils/geo.js';

/**
 * FleetAgent: tracks vehicle telemetry, selects optimal vehicles for orders,
 * simulates GPS movement along routes, and detects mid-route hazards.
 */
export class FleetAgent {
  constructor({ repo, bus }) {
    this.name = 'FleetAgent';
    this.repo = repo;
    this.bus = bus;
    this.status = 'Monitoring 6 relief vehicles';
  }

  async selectVehicle({ supplierNodeId, campNodeId, quantity, nodes, edges, routePlanner, orderId }) {
    const vehicles = await this.repo.getAll('vehicles');
    const idleVehicles = vehicles.filter((v) => v.status === 'IDLE' && v.fuelPct > 10);

    if (idleVehicles.length === 0) {
      this.status = 'All vehicles currently deployed';
      return { ok: false, reason: 'NO_IDLE_VEHICLES' };
    }

    const candidates = [];
    for (const v of idleVehicles) {
      // Check both approach (vehicle -> supplier) and delivery (supplier -> camp)
      const approach = await routePlanner.planRoutes({
        fromNodeId: v.currentNodeId,
        toNodeId: supplierNodeId,
        nodes,
        edges,
        vehicleType: v.type,
        speedKmh: v.speedKmh,
        orderId
      });
      if (!approach.reachable) continue;

      const delivery = await routePlanner.planRoutes({
        fromNodeId: supplierNodeId,
        toNodeId: campNodeId,
        nodes,
        edges,
        vehicleType: v.type,
        speedKmh: v.speedKmh,
        orderId
      });
      if (!delivery.reachable) continue;

      const totalDist = approach.safest.totalDistanceKm + delivery.safest.totalDistanceKm;
      const capFit = v.capacity >= quantity ? 60 : -Math.min(40, (quantity - v.capacity) * 0.05);
      const amphibiousBonus =
        (v.type === 'amphibious' || v.type === 'boat') &&
        edges.some((e) => e.status === 'closed')
          ? 35
          : 0;
      const score = capFit + amphibiousBonus + v.fuelPct * 0.2 - totalDist * 0.45;

      candidates.push({ vehicle: v, approach, delivery, score });
    }

    if (candidates.length === 0) {
      this.status = 'No vehicle can reach corridor';
      return { ok: false, reason: 'NO_PASSABLE_ROUTE' };
    }

    candidates.sort((a, b) => b.score - a.score);
    const chosen = candidates[0];

    await this.bus.recordAgentActivity({
      agent: this.name,
      action: 'VEHICLE_SELECTED',
      detail: `Assigned ${chosen.vehicle.name} (${chosen.vehicle.type}, cap ${chosen.vehicle.capacity}, fuel ${Math.round(chosen.vehicle.fuelPct)}%).`,
      orderId
    });

    return {
      ok: true,
      vehicle: chosen.vehicle,
      approach: chosen.approach,
      delivery: chosen.delivery
    };
  }

  async dispatchVehicle(vehicle, routePlan, orderId) {
    const updated = await this.repo.update('vehicles', vehicle.id, {
      status: 'EN_ROUTE',
      assignedOrderId: orderId,
      route: {
        ...routePlan,
        segmentIndex: 0,
        segmentProgress: 0
      }
    });
    this.bus.emit('vehicle:updated', updated);
    return updated;
  }

  async holdVehicle(vehicleId, reason, orderId) {
    const updated = await this.repo.update('vehicles', vehicleId, {
      status: 'HELD'
    });
    await this.bus.recordAgentActivity({
      agent: this.name,
      action: 'VEHICLE_HELD',
      detail: `${updated?.name || vehicleId} held in safe staging: ${reason}`,
      orderId,
      severity: 'WARNING'
    });
    if (updated) this.bus.emit('vehicle:updated', updated);
    return updated;
  }

  async tick(dtSeconds, simSpeed = 1) {
    const [vehicles, nodes, edges] = await Promise.all([
      this.repo.getAll('vehicles'),
      this.repo.getAll('nodes'),
      this.repo.getAll('edges')
    ]);

    const nodeMap = new Map(nodes.map((n) => [n.id, n]));
    const edgeByPair = new Map();
    for (const e of edges) {
      edgeByPair.set(`${e.from}|${e.to}`, e);
      edgeByPair.set(`${e.to}|${e.from}`, e);
    }

    const active = vehicles.filter((v) => v.status === 'EN_ROUTE' && v.route?.pathNodes?.length >= 2);
    this.status =
      active.length > 0
        ? `${active.length} active unit(s) in transit`
        : `${vehicles.filter((v) => v.status === 'IDLE').length}/${vehicles.length} units standby`;

    for (const v of active) {
      const pathNodes = v.route.pathNodes;
      let segIdx = v.route.segmentIndex ?? 0;
      let segProg = v.route.segmentProgress ?? 0;

      // Check remaining route segments for newly closed/impassable roads
      const isAmphibious = v.type === 'amphibious' || v.type === 'boat';
      let blockedEdge = null;
      for (let i = segIdx; i < pathNodes.length - 1; i++) {
        const edge = edgeByPair.get(`${pathNodes[i]}|${pathNodes[i + 1]}`);
        if (!edge) continue;
        if (edge.status === 'closed' && !(isAmphibious && edge.waterway)) {
          blockedEdge = edge;
          break;
        }
        if (!isAmphibious && edge.hazardScore >= 0.82) {
          blockedEdge = edge;
          break;
        }
      }

      if (blockedEdge) {
        this.bus.emit('fleet:reroute_needed', {
          vehicle: v,
          orderId: v.assignedOrderId,
          fromNodeId: pathNodes[segIdx],
          blockedEdge,
          reason: `Corridor ${blockedEdge.id} is ${blockedEdge.status} (hazard ${Math.round(blockedEdge.hazardScore * 100)}%)`
        });
        continue;
      }

      const fromId = pathNodes[segIdx];
      const toId = pathNodes[segIdx + 1];
      const fromNode = nodeMap.get(fromId);
      const toNode = nodeMap.get(toId);
      const currentEdge = edgeByPair.get(`${fromId}|${toId}`);

      if (!fromNode || !toNode || !currentEdge) continue;

      const speedPenalty = currentEdge.status === 'degraded' ? 0.6 : 1.0;
      // 180x simulation time compression so routes complete cleanly within ~12-25s at 1x speed
      const kmMoved = (v.speedKmh / 3600) * 180 * dtSeconds * simSpeed * speedPenalty;
      const edgeDist = Math.max(1, currentEdge.distanceKm);
      segProg += kmMoved / edgeDist;

      while (segProg >= 1 && segIdx < pathNodes.length - 1) {
        segProg -= 1;
        segIdx += 1;
      }

      if (segIdx >= pathNodes.length - 1) {
        const destId = pathNodes[pathNodes.length - 1];
        const destNode = nodeMap.get(destId) || toNode;
        const finished = await this.repo.update('vehicles', v.id, {
          status: 'IDLE',
          currentNodeId: destId,
          lat: destNode.lat,
          lng: destNode.lng,
          fuelPct: Math.max(15, Number((v.fuelPct - 2.5).toFixed(1))),
          assignedOrderId: null,
          route: null
        });
        this.bus.emit('vehicle:updated', finished);
        this.bus.emit('fleet:arrived', {
          vehicle: finished,
          orderId: v.assignedOrderId,
          destinationNodeId: destId
        });
      } else {
        const curFrom = nodeMap.get(pathNodes[segIdx]);
        const curTo = nodeMap.get(pathNodes[segIdx + 1]);
        const pos = interpolateCoord(curFrom, curTo, segProg);
        const updated = await this.repo.update('vehicles', v.id, {
          currentNodeId: pathNodes[segIdx],
          lat: pos.lat,
          lng: pos.lng,
          fuelPct: Math.max(10, Number((v.fuelPct - kmMoved * 0.08).toFixed(1))),
          route: {
            ...v.route,
            segmentIndex: segIdx,
            segmentProgress: Number(segProg.toFixed(3))
          }
        });
        this.bus.emit('vehicle:updated', updated);
      }
    }
  }
}
