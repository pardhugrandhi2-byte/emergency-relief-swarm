/**
 * RoutePlannerAgent: Dijkstra shortest/safest path on the road graph where
 * edgeCost = distanceKm * (1 + k * hazardScore).
 * Computes both Safest (k=5.0) and Fastest (k=0.5) routes and explains why the safest route was chosen.
 */
export class RoutePlannerAgent {
  constructor({ gemini, bus }) {
    this.name = 'RoutePlannerAgent';
    this.gemini = gemini;
    this.bus = bus;
    this.status = 'Ready for pathfinding';
  }

  _canTraverse(edge, vehicleType = 'truck') {
    const isAmphibious = vehicleType === 'amphibious' || vehicleType === 'boat';
    if (edge.status === 'closed') {
      // Amphibious and boat units can traverse flood-closed waterway corridors
      return isAmphibious && Boolean(edge.waterway);
    }
    return true;
  }

  _dijkstra({ startNodeId, endNodeId, nodes, edges, k, vehicleType = 'truck' }) {
    if (startNodeId === endNodeId) {
      return {
        reachable: true,
        pathNodes: [startNodeId],
        pathEdges: [],
        totalDistanceKm: 0,
        weightedCost: 0,
        maxHazard: 0,
        avgHazard: 0,
        degradedCount: 0
      };
    }

    const adj = new Map();
    for (const n of nodes) adj.set(n.id, []);

    for (const edge of edges) {
      if (!this._canTraverse(edge, vehicleType)) continue;
      const hazardPenalty = edge.status === 'closed' ? 0.55 : edge.hazardScore;
      const classMultiplier =
        vehicleType === 'boat' && !edge.waterway ? 1.85 : edge.status === 'degraded' ? 1.25 : 1.0;
      const cost = edge.distanceKm * (1 + k * hazardPenalty) * classMultiplier;

      adj.get(edge.from)?.push({ to: edge.to, edge, cost });
      adj.get(edge.to)?.push({ to: edge.from, edge, cost });
    }

    const dist = new Map();
    const prev = new Map();
    const visited = new Set();

    for (const n of nodes) dist.set(n.id, Infinity);
    dist.set(startNodeId, 0);

    while (visited.size < nodes.length) {
      let current = null;
      let best = Infinity;
      for (const [id, d] of dist.entries()) {
        if (!visited.has(id) && d < best) {
          best = d;
          current = id;
        }
      }
      if (!current || best === Infinity) break;
      if (current === endNodeId) break;
      visited.add(current);

      for (const neighbor of adj.get(current) || []) {
        if (visited.has(neighbor.to)) continue;
        const alt = best + neighbor.cost;
        if (alt < dist.get(neighbor.to)) {
          dist.set(neighbor.to, alt);
          prev.set(neighbor.to, { nodeId: current, edge: neighbor.edge });
        }
      }
    }

    if (!prev.has(endNodeId)) {
      return { reachable: false };
    }

    const pathNodes = [];
    const pathEdges = [];
    let cursor = endNodeId;
    while (cursor) {
      pathNodes.unshift(cursor);
      const step = prev.get(cursor);
      if (!step) break;
      pathEdges.unshift(step.edge);
      cursor = step.nodeId;
    }

    const totalDistanceKm = Math.round(pathEdges.reduce((s, e) => s + e.distanceKm, 0));
    const maxHazard = Number(
      pathEdges.reduce((m, e) => Math.max(m, e.hazardScore), 0).toFixed(2)
    );
    const avgHazard = Number(
      (pathEdges.reduce((s, e) => s + e.hazardScore, 0) / Math.max(1, pathEdges.length)).toFixed(2)
    );
    const degradedCount = pathEdges.filter((e) => e.status === 'degraded').length;

    return {
      reachable: true,
      pathNodes,
      pathEdges,
      totalDistanceKm,
      weightedCost: Number(dist.get(endNodeId).toFixed(1)),
      maxHazard,
      avgHazard,
      degradedCount
    };
  }

  async planRoutes({
    fromNodeId,
    toNodeId,
    nodes,
    edges,
    vehicleType = 'truck',
    speedKmh = 60,
    orderId = null
  }) {
    this.status = `Computing safest & fastest paths (${fromNodeId} -> ${toNodeId})`;

    const safest = this._dijkstra({
      startNodeId: fromNodeId,
      endNodeId: toNodeId,
      nodes,
      edges,
      k: 5.0,
      vehicleType
    });

    const fastest = this._dijkstra({
      startNodeId: fromNodeId,
      endNodeId: toNodeId,
      nodes,
      edges,
      k: 0.5,
      vehicleType
    });

    if (!safest.reachable) {
      this.status = `No passable route for ${vehicleType}`;
      return { reachable: false, safest: null, fastest: null, explanation: 'All connecting corridors are closed.' };
    }

    const calcEtaMin = (route) => {
      const slowFactor = 1 + route.avgHazard * 0.45;
      return Math.max(1, Math.round((route.totalDistanceKm / Math.max(20, speedKmh)) * 60 * slowFactor));
    };

    safest.estimatedMinutes = calcEtaMin(safest);
    if (fastest.reachable) {
      fastest.estimatedMinutes = calcEtaMin(fastest);
    }

    const nodeMap = new Map(nodes.map((n) => [n.id, n.name]));
    const safestNames = safest.pathNodes.map((id) => nodeMap.get(id) || id).join(' -> ');
    const closedCount = edges.filter((e) => e.status === 'closed').length;

    const fallback = () => {
      const diffKm = fastest.reachable ? safest.totalDistanceKm - fastest.totalDistanceKm : 0;
      if (diffKm > 0) {
        return `Selected safest corridor (${safest.totalDistanceKm} km, max hazard ${Math.round(safest.maxHazard * 100)}%) adding ${diffKm} km to bypass higher-risk roads (${closedCount} regional closures).`;
      }
      return `Selected optimal route via ${safestNames} (${safest.totalDistanceKm} km, ~${safest.estimatedMinutes} min, max hazard ${Math.round(safest.maxHazard * 100)}%).`;
    };

    const prompt = [
      'In ONE plain-language sentence (max 26 words), explain why the safest relief delivery route was chosen over the fastest route.',
      `Vehicle type: ${vehicleType}`,
      `Safest route: ${safest.totalDistanceKm} km, max hazard ${Math.round(safest.maxHazard * 100)}%, degraded segments: ${safest.degradedCount}, path: ${safestNames}`,
      fastest.reachable
        ? `Fastest route: ${fastest.totalDistanceKm} km, max hazard ${Math.round(fastest.maxHazard * 100)}%, degraded segments: ${fastest.degradedCount}`
        : 'Fastest route unavailable',
      `Closed roads in region: ${closedCount}`
    ].join('\n');

    const { text: explanation } = await this.gemini.generateText(prompt, fallback, { timeoutMs: 4000 });

    await this.bus.recordAgentActivity({
      agent: this.name,
      action: 'ROUTE_COMPUTED',
      detail: `${safestNames} (${safest.totalDistanceKm} km, risk ${Math.round(safest.maxHazard * 100)}%). ${explanation}`,
      orderId
    });

    this.status = `Planned ${safest.totalDistanceKm} km corridor`;

    return {
      reachable: true,
      safest,
      fastest: fastest.reachable ? fastest : safest,
      explanation: explanation.replace(/\s+/g, ' ').trim()
    };
  }
}
