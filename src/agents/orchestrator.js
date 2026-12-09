import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import { SCENARIOS } from '../config/world.js';
import { env } from '../config/env.js';
import { logger } from '../utils/logger.js';
import { WeatherAgent } from './weatherAgent.js';
import { SupplyAgent } from './supplyAgent.js';
import { RoutePlannerAgent } from './routePlannerAgent.js';
import { FleetAgent } from './fleetAgent.js';
import { DispatcherAgent } from './dispatcherAgent.js';
import { CommanderAgent } from './commanderAgent.js';

/**
 * SwarmOrchestrator: EventEmitter bus connecting all 6 autonomous agents.
 * Isolates agent errors so a failing agent never crashes the server,
 * persists every agent step to `agent_log`, and broadcasts live updates via SSE.
 */
export class SwarmOrchestrator extends EventEmitter {
  constructor({ repo, weatherService, gemini, disableBackgroundLoops = env.disableBackgroundLoops }) {
    super();
    this.setMaxListeners(50);
    this.repo = repo;
    this.weatherService = weatherService;
    this.gemini = gemini;

    this.weatherAgent = new WeatherAgent({ repo, weatherService, gemini, bus: this });
    this.supplyAgent = new SupplyAgent({ repo, bus: this });
    this.routePlanner = new RoutePlannerAgent({ gemini, bus: this });
    this.fleetAgent = new FleetAgent({ repo, bus: this });
    this.dispatcherAgent = new DispatcherAgent({
      repo,
      supplyAgent: this.supplyAgent,
      fleetAgent: this.fleetAgent,
      routePlanner: this.routePlanner,
      bus: this
    });
    this.commanderAgent = new CommanderAgent({ repo, gemini, bus: this });

    this.agents = [
      this.weatherAgent,
      this.fleetAgent,
      this.supplyAgent,
      this.routePlanner,
      this.dispatcherAgent,
      this.commanderAgent
    ];

    this._simTimer = null;
    this._weatherTimer = null;
    this._reportTimer = null;
    this._demoTimers = [];
    this._tickBusy = false;
    this.disableBackgroundLoops = disableBackgroundLoops;

    this._wireBusHandlers();
  }

  _safeOn(eventName, handler) {
    this.on(eventName, async (payload) => {
      try {
        await handler(payload);
      } catch (err) {
        logger.error(`Swarm event handler error on ${eventName}`, { error: err.message });
        await this.recordAgentActivity({
          agent: 'SwarmOrchestrator',
          action: 'HANDLER_ERROR_ISOLATED',
          detail: `Isolated error on ${eventName}: ${err.message}`,
          severity: 'ERROR'
        });
      }
    });
  }

  _wireBusHandlers() {
    this._safeOn('fleet:reroute_needed', async (payload) => {
      await this.dispatcherAgent.handleRerouteRequest(payload);
    });

    this._safeOn('fleet:arrived', async (payload) => {
      await this.dispatcherAgent.handleVehicleArrived(payload);
    });

    this._safeOn('weather:hazard_changed', async ({ changedEdges }) => {
      // Check active orders immediately when road conditions worsen
      if (changedEdges.some((c) => c.edge.status === 'closed' || c.edge.status === 'degraded')) {
        await this.dispatcherAgent.retryHeldOrders();
      }
    });
  }

  async recordAgentActivity({ agent, action, detail, orderId = null, severity = 'INFO' }) {
    const entry = {
      id: `log-${crypto.randomUUID().slice(0, 10)}`,
      agent,
      action,
      detail,
      orderId,
      severity,
      timestamp: new Date().toISOString()
    };
    await this.repo.appendAgentLog(entry);
    this.emit('agent:log', entry);
    return entry;
  }

  getAgentStatuses() {
    return this.agents.map((a) => ({
      name: a.name,
      status: a.status
    }));
  }

  async start() {
    await this.weatherAgent.evaluateWeather({ reason: 'startup', emitAlerts: false });
    await this.commanderAgent.generateSituationReport({ language: 'en', reason: 'startup' });

    if (this.disableBackgroundLoops) return;

    this._simTimer = setInterval(async () => {
      if (this._tickBusy) return;
      this._tickBusy = true;
      try {
        const sim = await this.repo.getSimulationState();
        if (!sim?.paused) {
          await this.fleetAgent.tick(env.simTickMs / 1000, sim?.simSpeed || 1);
        }
      } catch (err) {
        logger.error('Simulation tick failed', { error: err.message });
      } finally {
        this._tickBusy = false;
      }
    }, env.simTickMs);

    this._weatherTimer = setInterval(async () => {
      try {
        const sim = await this.repo.getSimulationState();
        if (!sim?.paused) {
          await this.weatherAgent.evaluateWeather({ reason: 'scheduled-poll' });
        }
      } catch (err) {
        logger.error('Scheduled weather poll failed', { error: err.message });
      }
    }, 60_000);

    this._reportTimer = setInterval(async () => {
      try {
        const sim = await this.repo.getSimulationState();
        if (!sim?.paused) {
          await this.commanderAgent.generateSituationReport({
            language: sim?.language || 'en',
            reason: 'periodic'
          });
        }
      } catch (err) {
        logger.error('Periodic Commander report failed', { error: err.message });
      }
    }, 90_000);
  }

  stop() {
    if (this._simTimer) clearInterval(this._simTimer);
    if (this._weatherTimer) clearInterval(this._weatherTimer);
    if (this._reportTimer) clearInterval(this._reportTimer);
    this._clearDemoTimers();
  }

  _clearDemoTimers() {
    for (const t of this._demoTimers) clearTimeout(t);
    this._demoTimers = [];
  }

  async setScenario(scenario) {
    if (!Object.values(SCENARIOS).includes(scenario)) {
      throw new Error(`Invalid scenario: ${scenario}`);
    }
    const sim = await this.repo.updateSimulationState({ scenario });
    await this.weatherAgent.evaluateWeather({ reason: `scenario-${scenario}` });
    this.emit('simulation:updated', sim);
    return sim;
  }

  async updateSimulationControls({ simSpeed, paused, language }) {
    const patch = {};
    if (typeof simSpeed === 'number') patch.simSpeed = simSpeed;
    if (typeof paused === 'boolean') patch.paused = paused;
    if (typeof language === 'string') patch.language = language;
    const sim = await this.repo.updateSimulationState(patch);
    this.emit('simulation:updated', sim);
    return sim;
  }

  async resetWorld() {
    this._clearDemoTimers();
    this.weatherAgent.lastAlertKey.clear();
    const sim = await this.repo.resetWorld();
    await this.weatherAgent.evaluateWeather({ reason: 'world-reset', emitAlerts: false });
    await this.commanderAgent.generateSituationReport({ language: sim.language || 'en', reason: 'reset' });
    this.emit('world:reset', sim);
    return sim;
  }

  /**
   * One-click 60s scripted demo:
   * 0s: Reset to NORMAL, dispatch urgent relief order to Tillamook via coastal/Beaverton road
   * 8s: Escalate scenario to FLOOD -> closes flood-prone roads mid-route -> forces automatic reroute!
   * 30s: Second critical medical order dispatched using amphibious/alternate corridor
   * 52s: CommanderAgent compiles final Situation Report
   */
  async startDemo60s() {
    this._clearDemoTimers();
    await this.resetWorld();
    await this.repo.updateSimulationState({ demoRunning: true, simSpeed: 2, paused: false });

    await this.recordAgentActivity({
      agent: 'SwarmOrchestrator',
      action: 'DEMO_STARTED',
      detail: '60s Live Demo launched: dispatching initial relief convoy under NORMAL conditions.'
    });

    // T+0s: Order to Tillamook Coastal Camp (takes Beaverton->Tillamook or McMinnville->Tillamook)
    await this.dispatcherAgent.createAndDispatchOrder({
      campId: 'camp-tillamook',
      item: 'water',
      quantity: 300,
      urgency: 'high'
    });

    // T+5s: Escalate to HEAVY_RAIN then FLOOD at T+10s to force mid-route rerouting
    this._demoTimers.push(
      setTimeout(async () => {
        try {
          await this.setScenario(SCENARIOS.HEAVY_RAIN);
        } catch (err) {
          logger.error('Demo step heavy rain failed', { error: err.message });
        }
      }, 5000)
    );

    this._demoTimers.push(
      setTimeout(async () => {
        try {
          await this.setScenario(SCENARIOS.FLOOD);
          // Dispatch urgent medicine to St. Helens while flood is active
          await this.dispatcherAgent.createAndDispatchOrder({
            campId: 'camp-sthelens',
            item: 'medicine',
            quantity: 80,
            urgency: 'critical'
          });
        } catch (err) {
          logger.error('Demo step flood failed', { error: err.message });
        }
      }, 10_000)
    );

    this._demoTimers.push(
      setTimeout(async () => {
        try {
          const sim = await this.repo.getSimulationState();
          await this.commanderAgent.generateSituationReport({
            language: sim?.language || 'en',
            reason: 'demo-summary'
          });
          await this.repo.updateSimulationState({ demoRunning: false });
          this.emit('simulation:updated', await this.repo.getSimulationState());
          await this.recordAgentActivity({
            agent: 'SwarmOrchestrator',
            action: 'DEMO_COMPLETED',
            detail: '60s Live Demo sequence completed.'
          });
        } catch (err) {
          logger.error('Demo completion step failed', { error: err.message });
        }
      }, 52_000)
    );

    const sim = await this.repo.getSimulationState();
    this.emit('simulation:updated', sim);
    return sim;
  }
}
