/**
 * Seeded world graph, suppliers, vehicles, relief camps, and scenario presets.
 * Uses real Pacific Northwest coordinates so Open-Meteo returns real weather per node.
 */

export const SCENARIOS = {
  NORMAL: 'NORMAL',
  HEAVY_RAIN: 'HEAVY_RAIN',
  FLOOD: 'FLOOD'
};

export const ITEM_TYPES = ['medicine', 'water', 'food', 'blankets', 'fuel'];

export const URGENCY_LEVELS = ['critical', 'high', 'medium', 'low'];

export const ITEM_PRIORITY = {
  medicine: 5,
  water: 4,
  food: 3,
  blankets: 2,
  fuel: 1
};

export const URGENCY_WEIGHT = {
  critical: 4,
  high: 3,
  medium: 2,
  low: 1
};

export const ORDER_STATUS = {
  REQUESTED: 'REQUESTED',
  PLANNED: 'PLANNED',
  DISPATCHED: 'DISPATCHED',
  IN_TRANSIT: 'IN_TRANSIT',
  REROUTED: 'REROUTED',
  DELIVERED: 'DELIVERED',
  HELD: 'HELD',
  FAILED: 'FAILED'
};

export function createInitialNodes() {
  return [
    {
      id: 'node-portland',
      name: 'Portland Central Hub',
      type: 'hub',
      lat: 45.5152,
      lng: -122.6784,
      elevationM: 15,
      hazardScore: 0.08,
      status: 'normal'
    },
    {
      id: 'node-beaverton',
      name: 'Beaverton Med Depot',
      type: 'warehouse',
      lat: 45.4871,
      lng: -122.8037,
      elevationM: 58,
      hazardScore: 0.06,
      status: 'normal'
    },
    {
      id: 'node-salem',
      name: 'Salem Valley Warehouse',
      type: 'warehouse',
      lat: 44.9429,
      lng: -123.0351,
      elevationM: 47,
      hazardScore: 0.05,
      status: 'normal'
    },
    {
      id: 'node-gresham',
      name: 'Gresham East Staging',
      type: 'junction',
      lat: 45.5023,
      lng: -122.4310,
      elevationM: 92,
      hazardScore: 0.07,
      status: 'normal'
    },
    {
      id: 'node-hoodriver',
      name: 'Hood River Gorge Camp',
      type: 'camp',
      lat: 45.7054,
      lng: -121.5215,
      elevationM: 49,
      hazardScore: 0.10,
      status: 'normal'
    },
    {
      id: 'node-sthelens',
      name: 'St. Helens River Camp',
      type: 'camp',
      lat: 45.8640,
      lng: -122.8065,
      elevationM: 12,
      hazardScore: 0.14,
      status: 'normal'
    },
    {
      id: 'node-longview',
      name: 'Longview Bridge Crossing',
      type: 'junction',
      lat: 46.1382,
      lng: -122.9382,
      elevationM: 6,
      hazardScore: 0.15,
      status: 'normal'
    },
    {
      id: 'node-astoria',
      name: 'Astoria Coastal Junction',
      type: 'junction',
      lat: 46.1879,
      lng: -123.8313,
      elevationM: 9,
      hazardScore: 0.18,
      status: 'normal'
    },
    {
      id: 'node-tillamook',
      name: 'Tillamook Coastal Camp',
      type: 'camp',
      lat: 45.4562,
      lng: -123.8440,
      elevationM: 7,
      hazardScore: 0.16,
      status: 'normal'
    },
    {
      id: 'node-mcminnville',
      name: 'McMinnville Valley Junction',
      type: 'junction',
      lat: 45.2101,
      lng: -123.1987,
      elevationM: 48,
      hazardScore: 0.06,
      status: 'normal'
    },
    {
      id: 'node-corvallis',
      name: 'Corvallis South Junction',
      type: 'junction',
      lat: 44.5646,
      lng: -123.2620,
      elevationM: 72,
      hazardScore: 0.05,
      status: 'normal'
    },
    {
      id: 'node-newport',
      name: 'Newport Bay Camp',
      type: 'camp',
      lat: 44.6368,
      lng: -124.0535,
      elevationM: 18,
      hazardScore: 0.14,
      status: 'normal'
    }
  ];
}

export function createInitialEdges() {
  return [
    {
      id: 'edge-portland-beaverton',
      from: 'node-portland',
      to: 'node-beaverton',
      distanceKm: 13,
      roadClass: 'highway',
      floodProne: false,
      waterway: false,
      hazardScore: 0.07,
      status: 'open'
    },
    {
      id: 'edge-portland-gresham',
      from: 'node-portland',
      to: 'node-gresham',
      distanceKm: 21,
      roadClass: 'highway',
      floodProne: false,
      waterway: false,
      hazardScore: 0.08,
      status: 'open'
    },
    {
      id: 'edge-gresham-hoodriver',
      from: 'node-gresham',
      to: 'node-hoodriver',
      distanceKm: 74,
      roadClass: 'highway',
      floodProne: true,
      waterway: true,
      hazardScore: 0.12,
      status: 'open'
    },
    {
      id: 'edge-portland-sthelens',
      from: 'node-portland',
      to: 'node-sthelens',
      distanceKm: 44,
      roadClass: 'arterial',
      floodProne: true,
      waterway: true,
      hazardScore: 0.14,
      status: 'open'
    },
    {
      id: 'edge-sthelens-longview',
      from: 'node-sthelens',
      to: 'node-longview',
      distanceKm: 34,
      roadClass: 'bridge',
      floodProne: true,
      waterway: true,
      hazardScore: 0.15,
      status: 'open'
    },
    {
      id: 'edge-longview-astoria',
      from: 'node-longview',
      to: 'node-astoria',
      distanceKm: 78,
      roadClass: 'arterial',
      floodProne: true,
      waterway: true,
      hazardScore: 0.16,
      status: 'open'
    },
    {
      id: 'edge-astoria-tillamook',
      from: 'node-astoria',
      to: 'node-tillamook',
      distanceKm: 92,
      roadClass: 'rural',
      floodProne: true,
      waterway: true,
      hazardScore: 0.18,
      status: 'open'
    },
    {
      id: 'edge-beaverton-tillamook',
      from: 'node-beaverton',
      to: 'node-tillamook',
      distanceKm: 96,
      roadClass: 'rural',
      floodProne: true,
      waterway: false,
      hazardScore: 0.15,
      status: 'open'
    },
    {
      id: 'edge-beaverton-mcminnville',
      from: 'node-beaverton',
      to: 'node-mcminnville',
      distanceKm: 48,
      roadClass: 'arterial',
      floodProne: false,
      waterway: false,
      hazardScore: 0.06,
      status: 'open'
    },
    {
      id: 'edge-portland-salem',
      from: 'node-portland',
      to: 'node-salem',
      distanceKm: 74,
      roadClass: 'highway',
      floodProne: false,
      waterway: false,
      hazardScore: 0.07,
      status: 'open'
    },
    {
      id: 'edge-mcminnville-tillamook',
      from: 'node-mcminnville',
      to: 'node-tillamook',
      distanceKm: 72,
      roadClass: 'arterial',
      floodProne: false,
      waterway: false,
      hazardScore: 0.10,
      status: 'open'
    },
    {
      id: 'edge-mcminnville-salem',
      from: 'node-mcminnville',
      to: 'node-salem',
      distanceKm: 36,
      roadClass: 'arterial',
      floodProne: false,
      waterway: false,
      hazardScore: 0.06,
      status: 'open'
    },
    {
      id: 'edge-salem-corvallis',
      from: 'node-salem',
      to: 'node-corvallis',
      distanceKm: 52,
      roadClass: 'highway',
      floodProne: false,
      waterway: false,
      hazardScore: 0.05,
      status: 'open'
    },
    {
      id: 'edge-corvallis-newport',
      from: 'node-corvallis',
      to: 'node-newport',
      distanceKm: 82,
      roadClass: 'arterial',
      floodProne: false,
      waterway: false,
      hazardScore: 0.09,
      status: 'open'
    },
    {
      id: 'edge-tillamook-newport',
      from: 'node-tillamook',
      to: 'node-newport',
      distanceKm: 105,
      roadClass: 'rural',
      floodProne: true,
      waterway: true,
      hazardScore: 0.16,
      status: 'open'
    },
    {
      id: 'edge-beaverton-sthelens',
      from: 'node-beaverton',
      to: 'node-sthelens',
      distanceKm: 49,
      roadClass: 'rural',
      floodProne: false,
      waterway: false,
      hazardScore: 0.09,
      status: 'open'
    },
    {
      id: 'edge-salem-gresham',
      from: 'node-salem',
      to: 'node-gresham',
      distanceKm: 84,
      roadClass: 'arterial',
      floodProne: false,
      waterway: false,
      hazardScore: 0.07,
      status: 'open'
    },
    {
      id: 'edge-longview-beaverton',
      from: 'node-longview',
      to: 'node-beaverton',
      distanceKm: 75,
      roadClass: 'highway',
      floodProne: false,
      waterway: false,
      hazardScore: 0.08,
      status: 'open'
    },
    {
      id: 'edge-gresham-sthelens',
      from: 'node-gresham',
      to: 'node-sthelens',
      distanceKm: 55,
      roadClass: 'arterial',
      floodProne: false,
      waterway: false,
      hazardScore: 0.09,
      status: 'open'
    },
    {
      id: 'edge-salem-hoodriver',
      from: 'node-salem',
      to: 'node-hoodriver',
      distanceKm: 138,
      roadClass: 'arterial',
      floodProne: false,
      waterway: false,
      hazardScore: 0.08,
      status: 'open'
    }
  ];
}

export function createInitialSuppliers() {
  return [
    {
      id: 'sup-portland',
      name: 'Portland Central Logistics',
      nodeId: 'node-portland',
      reliability: 0.96,
      inventory: {
        water: 2400,
        food: 1800,
        medicine: 450,
        blankets: 900,
        fuel: 1500
      },
      reserved: {
        water: 0,
        food: 0,
        medicine: 0,
        blankets: 0,
        fuel: 0
      }
    },
    {
      id: 'sup-beaverton',
      name: 'Beaverton Cold-Chain Depot',
      nodeId: 'node-beaverton',
      reliability: 0.94,
      inventory: {
        water: 900,
        food: 750,
        medicine: 700,
        blankets: 500,
        fuel: 600
      },
      reserved: {
        water: 0,
        food: 0,
        medicine: 0,
        blankets: 0,
        fuel: 0
      }
    },
    {
      id: 'sup-salem',
      name: 'Salem Valley Reserve',
      nodeId: 'node-salem',
      reliability: 0.91,
      inventory: {
        water: 1800,
        food: 2100,
        medicine: 300,
        blankets: 1200,
        fuel: 1400
      },
      reserved: {
        water: 0,
        food: 0,
        medicine: 0,
        blankets: 0,
        fuel: 0
      }
    }
  ];
}

export function createInitialVehicles() {
  return [
    {
      id: 'veh-1',
      name: 'Cascade Heavy Truck 01',
      type: 'truck',
      capacity: 1200,
      fuelPct: 92,
      speedKmh: 68,
      status: 'IDLE',
      currentNodeId: 'node-portland',
      lat: 45.5152,
      lng: -122.6784,
      assignedOrderId: null,
      route: null
    },
    {
      id: 'veh-2',
      name: 'Willamette Freight 02',
      type: 'truck',
      capacity: 1000,
      fuelPct: 88,
      speedKmh: 65,
      status: 'IDLE',
      currentNodeId: 'node-salem',
      lat: 44.9429,
      lng: -123.0351,
      assignedOrderId: null,
      route: null
    },
    {
      id: 'veh-3',
      name: 'Metro Rapid Van 03',
      type: 'van',
      capacity: 450,
      fuelPct: 95,
      speedKmh: 82,
      status: 'IDLE',
      currentNodeId: 'node-beaverton',
      lat: 45.4871,
      lng: -122.8037,
      assignedOrderId: null,
      route: null
    },
    {
      id: 'veh-4',
      name: 'Valley Med Van 04',
      type: 'van',
      capacity: 400,
      fuelPct: 84,
      speedKmh: 80,
      status: 'IDLE',
      currentNodeId: 'node-portland',
      lat: 45.5152,
      lng: -122.6784,
      assignedOrderId: null,
      route: null
    },
    {
      id: 'veh-5',
      name: 'Columbia Amphibious 05',
      type: 'amphibious',
      capacity: 600,
      fuelPct: 90,
      speedKmh: 48,
      status: 'IDLE',
      currentNodeId: 'node-portland',
      lat: 45.5152,
      lng: -122.6784,
      assignedOrderId: null,
      route: null
    },
    {
      id: 'veh-6',
      name: 'Pacific Rescue Boat 06',
      type: 'boat',
      capacity: 500,
      fuelPct: 87,
      speedKmh: 42,
      status: 'IDLE',
      currentNodeId: 'node-sthelens',
      lat: 45.8640,
      lng: -122.8065,
      assignedOrderId: null,
      route: null
    }
  ];
}

export function createInitialCamps() {
  return [
    {
      id: 'camp-tillamook',
      name: 'Tillamook Coastal Camp',
      nodeId: 'node-tillamook',
      population: 1450,
      needs: [
        { item: 'water', quantity: 350, urgency: 'high' },
        { item: 'medicine', quantity: 90, urgency: 'critical' }
      ],
      deliveredTotals: { water: 0, food: 0, medicine: 0, blankets: 0, fuel: 0 }
    },
    {
      id: 'camp-sthelens',
      name: 'St. Helens River Camp',
      nodeId: 'node-sthelens',
      population: 980,
      needs: [
        { item: 'food', quantity: 260, urgency: 'medium' },
        { item: 'blankets', quantity: 180, urgency: 'high' }
      ],
      deliveredTotals: { water: 0, food: 0, medicine: 0, blankets: 0, fuel: 0 }
    },
    {
      id: 'camp-hoodriver',
      name: 'Hood River Gorge Camp',
      nodeId: 'node-hoodriver',
      population: 1120,
      needs: [
        { item: 'medicine', quantity: 60, urgency: 'high' },
        { item: 'fuel', quantity: 200, urgency: 'medium' }
      ],
      deliveredTotals: { water: 0, food: 0, medicine: 0, blankets: 0, fuel: 0 }
    },
    {
      id: 'camp-newport',
      name: 'Newport Bay Camp',
      nodeId: 'node-newport',
      population: 1650,
      needs: [
        { item: 'water', quantity: 420, urgency: 'high' },
        { item: 'food', quantity: 320, urgency: 'medium' }
      ],
      deliveredTotals: { water: 0, food: 0, medicine: 0, blankets: 0, fuel: 0 }
    }
  ];
}
