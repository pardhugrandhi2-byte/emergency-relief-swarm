import crypto from 'node:crypto';
import { SCENARIOS } from '../config/world.js';

/**
 * WeatherAgent: polls Open-Meteo (cached 10m), blends real weather with active
 * disaster scenario, computes node & road hazards (0..1), and raises alerts.
 */
export class WeatherAgent {
  constructor({ repo, weatherService, gemini, bus }) {
    this.name = 'WeatherAgent';
    this.repo = repo;
    this.weatherService = weatherService;
    this.gemini = gemini;
    this.bus = bus;
    this.status = 'Monitoring regional telemetry';
    this.lastAlertKey = new Set();
  }

  _scenarioBoost(node, scenario) {
    const isLow = (node.elevationM ?? 50) < 20;
    const isCoastal = node.lng < -123.5;
    if (scenario === SCENARIOS.HEAVY_RAIN) {
      return 0.30 + (isLow ? 0.14 : 0) + (isCoastal ? 0.08 : 0);
    }
    if (scenario === SCENARIOS.FLOOD) {
      return 0.52 + (isLow ? 0.24 : 0.04) + (isCoastal ? 0.10 : 0);
    }
    return 0;
  }

  computeNodeHazard(weather, node, scenario) {
    const precipFactor = Math.min(0.45, (weather.precipitationMm || 0) * 0.045);
    const probFactor = Math.min(0.15, ((weather.rainProbPct || 0) / 100) * 0.15);
    const windFactor = Math.min(
      0.25,
      Math.max(0, ((weather.windGustsKmh || weather.windSpeedKmh || 0) - 20) / 80) * 0.25
    );
    const codeFactor = weather.weatherCode >= 80 ? 0.18 : weather.weatherCode >= 60 ? 0.1 : 0;
    const scenarioBoost = this._scenarioBoost(node, scenario);

    const raw = precipFactor + probFactor + windFactor + codeFactor + scenarioBoost;
    return Number(Math.max(0.02, Math.min(0.98, raw)).toFixed(2));
  }

  computeEdgeHazard(edge, nodeMap, scenario) {
    const fromNode = nodeMap.get(edge.from);
    const toNode = nodeMap.get(edge.to);
    const avgNodeHazard = ((fromNode?.hazardScore ?? 0.1) + (toNode?.hazardScore ?? 0.1)) / 2;

    let classBias = 0;
    if (scenario === SCENARIOS.HEAVY_RAIN) {
      if (edge.floodProne) classBias += 0.16;
      if (edge.roadClass === 'rural') classBias += 0.08;
    } else if (scenario === SCENARIOS.FLOOD) {
      if (edge.floodProne) classBias += 0.38;
      if (edge.roadClass === 'bridge') classBias += 0.18;
      if (edge.roadClass === 'rural') classBias += 0.14;
    }

    const hazardScore = Number(Math.max(0.02, Math.min(0.99, avgNodeHazard + classBias)).toFixed(2));

    let status = 'open';
    if (edge.manualStatus) {
      status = edge.manualStatus;
    } else if (hazardScore >= 0.78 || (scenario === SCENARIOS.FLOOD && edge.floodProne && edge.roadClass !== 'highway')) {
      status = 'closed';
    } else if (hazardScore >= 0.44 || (scenario === SCENARIOS.FLOOD && edge.floodProne)) {
      status = 'degraded';
    }

    return { hazardScore, status };
  }

  async _formatAlertMessage(subjectName, hazardScore, weather, scenario) {
    const fallback = () => {
      if (hazardScore >= 0.78) {
        return `CRITICAL (${scenario}): ${subjectName} hazard at ${Math.round(hazardScore * 100)}% (${weather.condition}, ${weather.precipitationMm}mm rain, gusts ${weather.windGustsKmh} km/h). Avoid standard ground transit.`;
      }
      return `WARNING (${scenario}): ${subjectName} experiencing elevated risk (${Math.round(hazardScore * 100)}%, ${weather.condition}). Use caution and prefer highland routes.`;
    };

    const prompt = [
      'Write ONE concise plain-language emergency weather alert sentence (max 24 words) for a disaster logistics control room.',
      `Location: ${subjectName}`,
      `Scenario: ${scenario}`,
      `Hazard score: ${Math.round(hazardScore * 100)}%`,
      `Weather: ${weather.condition}, precipitation ${weather.precipitationMm} mm, wind gusts ${weather.windGustsKmh} km/h.`
    ].join('\n');

    const { text } = await this.gemini.generateText(prompt, fallback, { timeoutMs: 4500 });
    return text.replace(/\s+/g, ' ').trim();
  }

  async evaluateWeather({ reason = 'periodic-poll', emitAlerts = true } = {}) {
    this.status = 'Polling Open-Meteo & scoring hazards';
    const sim = await this.repo.getSimulationState();
    const scenario = sim?.scenario || SCENARIOS.NORMAL;
    const nodes = await this.repo.getAll('nodes');
    const edges = await this.repo.getAll('edges');

    const weatherList = await this.weatherService.fetchAllNodes(nodes);
    const weatherMap = new Map(weatherList.map((w) => [w.nodeId, w]));

    const updatedNodes = [];
    const nodeMap = new Map();
    const newlyHighRiskNodes = [];

    for (const node of nodes) {
      const w = weatherMap.get(node.id);
      const hazardScore = this.computeNodeHazard(w, node, scenario);
      const prevStatus = node.status;
      const status = hazardScore >= 0.72 ? 'critical' : hazardScore >= 0.44 ? 'warning' : 'normal';
      const nextNode = {
        ...node,
        hazardScore,
        status,
        weather: w
      };
      await this.repo.upsert('nodes', nextNode);
      updatedNodes.push(nextNode);
      nodeMap.set(nextNode.id, nextNode);

      if (status !== 'normal' && status !== prevStatus) {
        newlyHighRiskNodes.push({ node: nextNode, weather: w });
      }
    }

    const updatedEdges = [];
    const changedEdges = [];

    for (const edge of edges) {
      const prevStatus = edge.status;
      const { hazardScore, status } = this.computeEdgeHazard(edge, nodeMap, scenario);
      const nextEdge = {
        ...edge,
        hazardScore,
        status
      };
      await this.repo.upsert('edges', nextEdge);
      updatedEdges.push(nextEdge);
      if (status !== prevStatus) {
        changedEdges.push({ edge: nextEdge, prevStatus });
      }
    }

    if (emitAlerts) {
      for (const { node, weather } of newlyHighRiskNodes.slice(0, 3)) {
        const alertKey = `${scenario}:${node.id}:${node.status}`;
        if (!this.lastAlertKey.has(alertKey)) {
          this.lastAlertKey.add(alertKey);
          const message = await this._formatAlertMessage(node.name, node.hazardScore, weather, scenario);
          const alert = {
            id: `alert-${crypto.randomUUID().slice(0, 8)}`,
            severity: node.status === 'critical' ? 'critical' : 'warning',
            source: this.name,
            nodeId: node.id,
            message,
            timestamp: new Date().toISOString()
          };
          await this.repo.addAlert(alert);
          await this.bus.recordAgentActivity({
            agent: this.name,
            action: 'RAISED_WEATHER_ALERT',
            detail: message,
            severity: node.status === 'critical' ? 'WARNING' : 'INFO'
          });
          this.bus.emit('alert:created', alert);
        }
      }
    }

    const closedCount = updatedEdges.filter((e) => e.status === 'closed').length;
    const degradedCount = updatedEdges.filter((e) => e.status === 'degraded').length;
    this.status = `Active (${scenario}): ${closedCount} closed, ${degradedCount} degraded roads`;

    await this.bus.recordAgentActivity({
      agent: this.name,
      action: 'HAZARD_SURVEY',
      detail: `Surveyed ${updatedNodes.length} nodes (${reason}) under ${scenario}: ${closedCount} roads closed, ${degradedCount} degraded.`
    });

    this.bus.emit('weather:updated', {
      scenario,
      nodes: updatedNodes,
      edges: updatedEdges,
      changedEdges
    });

    if (changedEdges.length > 0) {
      this.bus.emit('weather:hazard_changed', {
        scenario,
        changedEdges,
        nodes: updatedNodes,
        edges: updatedEdges
      });
    }

    return { scenario, nodes: updatedNodes, edges: updatedEdges, changedEdges };
  }
}
