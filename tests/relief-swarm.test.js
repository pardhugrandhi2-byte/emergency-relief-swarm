process.env.DISABLE_LIVE_WEATHER = 'true';
process.env.DISABLE_BACKGROUND_LOOPS = 'true';

import test from 'node:test';
import assert from 'node:assert/strict';
import supertest from 'supertest';
import http from 'node:http';
import { SCENARIOS, createInitialNodes, createInitialEdges, createInitialSuppliers, createInitialCamps, createInitialVehicles } from '../src/config/world.js';
import { InMemoryRepo } from '../src/db/inMemoryRepo.js';
import { WeatherAgent } from '../src/agents/weatherAgent.js';
import { WeatherService } from '../src/services/weatherService.js';
import { GeminiClient } from '../src/services/geminiClient.js';
import { RoutePlannerAgent } from '../src/agents/routePlannerAgent.js';
import { SupplyAgent } from '../src/agents/supplyAgent.js';
import { FleetAgent } from '../src/agents/fleetAgent.js';
import { DispatcherAgent } from '../src/agents/dispatcherAgent.js';

function eventBus() {
  return { emit() {}, async recordAgentActivity(entry) { return entry; } };
}

function routeAgent() { return new RoutePlannerAgent({ gemini: new GeminiClient(), bus: eventBus() }); }

test('initial world has 12 nodes', () => assert.equal(createInitialNodes().length, 12));
test('initial world has 3 suppliers', () => assert.equal(createInitialSuppliers().length, 3));
test('initial world has 6 vehicles', () => assert.equal(createInitialVehicles().length, 6));
test('initial world has 4 relief camps', () => assert.equal(createInitialCamps().length, 4));

test('hazard scoring rises in flood scenario', () => {
  const agent = new WeatherAgent({ repo:new InMemoryRepo(), weatherService:new WeatherService({disableLive:true}), gemini:new GeminiClient(), bus:eventBus() });
  const node = createInitialNodes()[0];
  const weather = { precipitationMm:2, rainProbPct:50, windGustsKmh:30, weatherCode:61 };
  const normal = agent.computeNodeHazard(weather,node,SCENARIOS.NORMAL);
  const flood = agent.computeNodeHazard(weather,node,SCENARIOS.FLOOD);
  assert.ok(flood > normal);
});

test('flood makes flood-prone edges closed or degraded', () => {
  const agent = new WeatherAgent({ repo:new InMemoryRepo(), weatherService:new WeatherService({disableLive:true}), gemini:new GeminiClient(), bus:eventBus() });
  const edge = createInitialEdges().find((e) => e.floodProne);
  const map = new Map(createInitialNodes().map((n) => [n.id,{...n,hazardScore:.8}]));
  const result = agent.computeEdgeHazard(edge,map,SCENARIOS.FLOOD);
  assert.ok(['closed','degraded'].includes(result.status));
});

test('Dijkstra returns a route between Portland and Tillamook', () => {
  const plan = routeAgent()._dijkstra({startNodeId:'node-portland',endNodeId:'node-tillamook',nodes:createInitialNodes(),edges:createInitialEdges(),k:5,vehicleType:'truck'});
  assert.equal(plan.reachable,true); assert.ok(plan.pathNodes.length > 2);
});

test('Dijkstra blocks a closed road', () => {
  const edges = createInitialEdges().map((e) => e.id === 'edge-portland-salem' ? {...e,status:'closed'} : e);
  const plan = routeAgent()._dijkstra({startNodeId:'node-portland',endNodeId:'node-salem',nodes:createInitialNodes(),edges,k:5,vehicleType:'truck'});
  assert.equal(plan.reachable,true);
  assert.ok(!plan.pathEdges.some((e) => e.status === 'closed'));
});

test('fastest and safest route plans are returned', async () => {
  const plan = await routeAgent().planRoutes({fromNodeId:'node-beaverton',toNodeId:'node-tillamook',nodes:createInitialNodes(),edges:createInitialEdges(),vehicleType:'truck'});
  assert.equal(plan.reachable,true); assert.ok(plan.safest.pathNodes.length); assert.ok(plan.fastest.pathNodes.length);
});

test('SupplyAgent ranks and reserves stock', async () => {
  const repo = new InMemoryRepo(); const supply = new SupplyAgent({repo,bus:eventBus()});
  const result = await supply.allocate({item:'medicine',quantity:100,targetNodeId:'node-tillamook',orderId:'test'});
  assert.equal(result.ok,true); assert.ok(result.allocations.length >= 1);
});

test('supply allocation can split across suppliers', async () => {
  const repo = new InMemoryRepo(); const supply = new SupplyAgent({repo,bus:eventBus()});
  const result = await supply.allocate({item:'water',quantity:3500,targetNodeId:'node-tillamook',orderId:'split-test'});
  assert.equal(result.ok,true); assert.ok(result.isSplit);
});

test('supplier reservation prevents double allocation past stock', async () => {
  const repo = new InMemoryRepo();
  const first = await repo.reserveSupplierStock('sup-portland','medicine',450);
  const second = await repo.reserveSupplierStock('sup-portland','medicine',1);
  assert.equal(first.ok,true); assert.equal(second.ok,false);
});

test('rollback releases reserved inventory', async () => {
  const repo = new InMemoryRepo(); await repo.reserveSupplierStock('sup-portland','water',100);
  await repo.releaseSupplierStock('sup-portland','water',100);
  const supplier = await repo.getById('suppliers','sup-portland');
  assert.equal(supplier.inventory.water,2400); assert.equal(supplier.reserved.water,0);
});

test('Dispatcher priority ranks medicine above water', () => {
  const dispatcher = new DispatcherAgent({repo:new InMemoryRepo(),supplyAgent:{},fleetAgent:{},routePlanner:{},bus:eventBus()});
  assert.ok(dispatcher.computePriorityScore('medicine','critical') > dispatcher.computePriorityScore('water','critical'));
});

test('FleetAgent has 6 initial vehicles', async () => assert.equal((await new InMemoryRepo().getAll('vehicles')).length,6));
test('FleetAgent status updates as GPS ticks', async () => { const repo=new InMemoryRepo(); const fleet=new FleetAgent({repo,bus:eventBus()}); await fleet.tick(1,1); assert.match(fleet.status,/standby|active/i); });

test('weather cache returns cached node data', async () => {
  const service = new WeatherService({disableLive:true,cacheTtlMs:600000});
  const node=createInitialNodes()[0]; const first=await service.fetchNodeWeather(node); const second=await service.fetchNodeWeather(node);
  assert.equal(second.cached,true); assert.equal(first.nodeId,second.nodeId);
});

test('weather fallback is deterministic', async () => {
  const service=new WeatherService({disableLive:true}); const node=createInitialNodes()[0]; const weather=await service.fetchNodeWeather(node);
  assert.equal(weather.source,'fallback-baseline'); assert.ok(weather.windGustsKmh > 0);
});

test('Gemini client uses deterministic fallback when key absent', async () => {
  const gemini=new GeminiClient({apiKey:''}); const result=await gemini.generateText('test',()=> 'fallback');
  assert.equal(result.source,'deterministic-fallback'); assert.equal(result.text,'fallback');
});

test('in-memory reset restores world', async () => { const repo=new InMemoryRepo(); await repo.updateSimulationState({scenario:'FLOOD'}); await repo.resetWorld(); const sim=await repo.getSimulationState(); assert.equal(sim.scenario,'NORMAL'); });

test('health and state APIs work', async () => { const {createApp}=await import('../src/server.js'); const app=await createApp({forceMemory:true,disableBackgroundLoops:true}); const request=supertest(app); const health=await request.get('/healthz'); assert.equal(health.status,200); const state=await request.get('/api/state'); assert.equal(state.status,200); assert.ok(Array.isArray(state.body.nodes)); });

test('POST validation returns consistent 400 shape', async () => { const {createApp}=await import('../src/server.js'); const app=await createApp({forceMemory:true,disableBackgroundLoops:true}); const response=await supertest(app).post('/api/requests').send({campId:'',item:'water',quantity:-2,urgency:'high'}); assert.equal(response.status,400); assert.equal(response.body.error.code,'VALIDATION_ERROR'); assert.ok(response.body.error.requestId); });

test('unknown relief camp returns a not found API error', async () => {
  const { createApp } = await import('../src/server.js');
  const app = await createApp({ forceMemory: true, disableBackgroundLoops: true });
  const response = await supertest(app).post('/api/requests').send({
    campId: 'unknown-camp',
    item: 'water',
    quantity: 100,
    urgency: 'high'
  });

  assert.equal(response.status, 404);
  assert.equal(response.body.error.code, 'NOT_FOUND');
});

test('SSE endpoint has streaming headers', async () => {
  const {createApp}=await import('../src/server.js');
  const app=await createApp({forceMemory:true,disableBackgroundLoops:true});
  const server=app.listen(0);
  await new Promise((resolve)=>server.once('listening',resolve));
  const port=server.address().port;
  await new Promise((resolve,reject)=>{
    const req=http.get(`http://127.0.0.1:${port}/api/events`,(response)=>{
      try {
        assert.equal(response.statusCode,200);
        assert.match(response.headers['content-type']||'',/text\/event-stream/);
        response.destroy();
        req.destroy();
        resolve();
      } catch (err) { reject(err); }
    });
    req.on('error',(err)=>reject(err));
  });
  if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
  await new Promise((resolve)=>server.close(resolve));
});

test('security headers and scenario endpoint work', async () => { const {createApp}=await import('../src/server.js'); const app=await createApp({forceMemory:true,disableBackgroundLoops:true}); const request=supertest(app); const head=await request.get('/healthz'); assert.ok(head.headers['x-content-type-options']); const scenario=await request.post('/api/scenario').send({scenario:'FLOOD'}); assert.equal(scenario.status,200); assert.equal(scenario.body.scenario,'FLOOD'); });

test('full request flow creates a planned or held order', async () => { const {createApp}=await import('../src/server.js'); const app=await createApp({forceMemory:true,disableBackgroundLoops:true}); const response=await supertest(app).post('/api/requests').set('idempotency-key','full-flow').send({campId:'camp-tillamook',item:'water',quantity:100,urgency:'high'}); assert.equal(response.status,201); assert.ok(['PLANNED','IN_TRANSIT','HELD','FAILED'].includes(response.body.order.status)); });

test('partial inventory reports the requested and unfilled quantities', async () => {
  const { createApp } = await import('../src/server.js');
  const app = await createApp({ forceMemory: true, disableBackgroundLoops: true });
  const repo = app.locals.repo;
  const suppliers = await repo.getAll('suppliers');

  for (const supplier of suppliers) {
    await repo.update('suppliers', supplier.id, {
      inventory: { ...supplier.inventory, water: 30 }
    });
  }

  const response = await supertest(app).post('/api/requests').send({
    campId: 'camp-tillamook',
    item: 'water',
    quantity: 100,
    urgency: 'high'
  });

  assert.equal(response.status, 201);
  assert.equal(response.body.order.requestedQuantity, 100);
  assert.equal(response.body.order.unfilledQuantity, 10);
  assert.ok(response.body.order.timeline.some((event) => event.detail.includes('10 could not be sourced')));
});

test('static UI exposes accessibility, language, and voice controls', async () => {
  const { readFileSync } = await import('node:fs');
  const html = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
  assert.match(html, /role="tablist"/);
  assert.match(html, /id="motionToggle"/);
  assert.match(html, /id="languageSelect"/);
  assert.match(html, /id="voiceButton"[^>]*hidden/);
  assert.match(html, /aria-live="polite"/);
});

test('all language translation files parse', async () => {
  const { readFileSync } = await import('node:fs');
  for (const lang of ['en', 'hi', 'te']) {
    const dictionary = JSON.parse(readFileSync(new URL(`../public/i18n/${lang}.json`, import.meta.url), 'utf8'));
    assert.ok(dictionary.dashboard && dictionary.report && dictionary.start, `${lang} is missing labels`);
  }
});
