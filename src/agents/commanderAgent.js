import crypto from 'node:crypto';

const LANGUAGE_NAMES = {
  en: 'English',
  es: 'Spanish',
  fr: 'French',
  hi: 'Hindi',
  te: 'Telugu'
};

/**
 * CommanderAgent: periodically or on-demand compiles a plain-language Situation Report
 * covering key risks, active deliveries, unmet needs, and top 3 recommended actions.
 */
export class CommanderAgent {
  constructor({ repo, gemini, bus }) {
    this.name = 'CommanderAgent';
    this.repo = repo;
    this.gemini = gemini;
    this.bus = bus;
    this.status = 'Ready for situation briefings';
  }

  _buildDeterministicReport({ sim, nodes, edges, vehicles, camps, orders, alerts, language }) {
    const closedRoads = edges.filter((e) => e.status === 'closed');
    const degradedRoads = edges.filter((e) => e.status === 'degraded');
    const highRiskNodes = nodes.filter((n) => n.hazardScore >= 0.45);
    const activeOrders = orders.filter((o) =>
      ['PLANNED', 'DISPATCHED', 'IN_TRANSIT', 'REROUTED', 'HELD'].includes(o.status)
    );
    const deliveredOrders = orders.filter((o) => o.status === 'DELIVERED');
    const idleVehicles = vehicles.filter((v) => v.status === 'IDLE');

    const unmetNeeds = [];
    for (const c of camps) {
      for (const n of c.needs || []) {
        if (n.quantity > 0) {
          unmetNeeds.push({
            campName: c.name,
            item: n.item,
            quantity: n.quantity,
            urgency: n.urgency
          });
        }
      }
    }

    const keyRisks = [
      `${sim.scenario} posture: ${closedRoads.length} closed road(s) and ${degradedRoads.length} degraded corridor(s).`,
      highRiskNodes.length > 0
        ? `Elevated hazard at ${highRiskNodes.map((n) => `${n.name} (${Math.round(n.hazardScore * 100)}%)`).join(', ')}.`
        : 'All regional nodes currently within nominal weather thresholds.',
      alerts[0]?.message || 'No critical weather escalations in the last cycle.'
    ];

    const activeDeliveries = activeOrders.map(
      (o) => `${o.quantity} ${o.item} -> ${o.campName} (${o.status}, ${o.vehicleName || 'pending unit'})`
    );

    const actionsEn = [
      closedRoads.length > 0
        ? `Prioritize amphibious/boat units for flood-affected coastal and river corridors (${closedRoads.map((r) => r.id).join(', ')}).`
        : 'Maintain pre-positioned fleet readiness across Portland, Beaverton, and Salem hubs.',
      unmetNeeds.length > 0
        ? `Dispatch immediate relief for ${unmetNeeds[0].campName} (${unmetNeeds[0].quantity} ${unmetNeeds[0].item}, ${unmetNeeds[0].urgency}).`
        : 'All registered camp baseline needs are currently covered.',
      `Keep ${idleVehicles.length} standby vehicle(s) fueled above 80% for surge medical or water requests.`
    ];

    const translations = {
      es: {
        summary: `Estado ${sim.scenario}: ${activeOrders.length} entregas activas, ${deliveredOrders.length} completadas, ${closedRoads.length} carreteras cerradas y ${unmetNeeds.length} necesidades pendientes.`,
        actions: [
          'Priorizar vehículos anfibios o botes en corredores inundados.',
          unmetNeeds[0]
            ? `Despachar ayuda urgente a ${unmetNeeds[0].campName} (${unmetNeeds[0].quantity} ${unmetNeeds[0].item}).`
            : 'Mantener reservas de suministro en centros principales.',
          `Mantener ${idleVehicles.length} vehículo(s) en espera con combustible suficiente.`
        ]
      },
      fr: {
        summary: `Posture ${sim.scenario} : ${activeOrders.length} livraison(s) active(s), ${deliveredOrders.length} terminée(s), ${closedRoads.length} route(s) fermée(s) et ${unmetNeeds.length} besoin(s) non couvert(s).`,
        actions: [
          'Prioriser les unités amphibies sur les corridors côtiers et fluviaux inondés.',
          unmetNeeds[0]
            ? `Envoyer un convoi prioritaire vers ${unmetNeeds[0].campName} (${unmetNeeds[0].quantity} ${unmetNeeds[0].item}).`
            : 'Maintenir les stocks stratégiques dans les trois entrepôts.',
          `Garder ${idleVehicles.length} véhicule(s) en réserve prêts au départ.`
        ]
      },
      hi: {
        summary: `आपात स्थिति (${sim.scenario}): ${activeOrders.length} सक्रिय डिलीवरी, ${deliveredOrders.length} पूर्ण, ${closedRoads.length} सड़कें बंद, और ${unmetNeeds.length} शिविर आवश्यकताएँ शेष हैं।`,
        actions: [
          'बाढ़ प्रभावित तटीय और नदी मार्गों पर एम्फीबियस और नाव इकाइयों को प्राथमिकता दें।',
          unmetNeeds[0]
            ? `${unmetNeeds[0].campName} के लिए तुरंत ${unmetNeeds[0].quantity} ${unmetNeeds[0].item} भेजें।`
            : 'सभी प्रमुख डिपो में ईंधन और चिकित्सा भंडार तैयार रखें।',
          `${idleVehicles.length} स्टैंडबाय वाहनों को आपातकालीन डिस्पैच के लिए तैयार रखें।`
        ]
      },
      te: {
        summary: `(${sim.scenario}) పరిస్థితి: ${activeOrders.length} డెలివరీలు చురుకుగా ఉన్నాయి, ${deliveredOrders.length} పూర్తయ్యాయి, ${closedRoads.length} రోడ్లు మూసివేయబడ్డాయి, ${unmetNeeds.length} అవసరాలు మిగిలాయి.`,
        actions: [
          'వరదపాలిత తీర మరియు నది మార్గాల్లో ఎంఫిబియస్ మరియు బోట్ యూనిట్లకు ప్రాధాన్యం ఇవ్వండి.',
          unmetNeeds[0]
            ? `${unmetNeeds[0].campName}కు వెంటనే ${unmetNeeds[0].quantity} ${unmetNeeds[0].item} పంపండి.`
            : 'ప్రధాన డిపోలలో ఇంధనం మరియు వైద్య సామగ్రిని సిద్ధంగా ఉంచండి.',
          `${idleVehicles.length} స్టాండ్‌బై వాహనాలను అత్యవసర పంపిణీకి సిద్ధంగా ఉంచండి.`
        ]
      }
    };

    const localized = translations[language];
    const summary =
      localized?.summary ||
      `Regional posture is ${sim.scenario}. ${activeOrders.length} active delivery order(s), ${deliveredOrders.length} completed, ${closedRoads.length} closed road(s), and ${unmetNeeds.length} open camp need(s).`;

    return {
      summary,
      keyRisks,
      activeDeliveries,
      unmetNeeds: unmetNeeds.map(
        (u) => `${u.campName}: ${u.quantity} ${u.item} (${u.urgency})`
      ),
      recommendedActions: localized?.actions || actionsEn
    };
  }

  async generateSituationReport({ language = 'en', reason = 'manual' } = {}) {
    const lang = LANGUAGE_NAMES[language] ? language : 'en';
    this.status = `Drafting ${LANGUAGE_NAMES[lang]} situation report`;

    const [sim, nodes, edges, vehicles, camps, orders, alerts] = await Promise.all([
      this.repo.getSimulationState(),
      this.repo.getAll('nodes'),
      this.repo.getAll('edges'),
      this.repo.getAll('vehicles'),
      this.repo.getAll('camps'),
      this.repo.getAll('orders'),
      this.repo.getAlerts(10)
    ]);

    const deterministic = this._buildDeterministicReport({
      sim,
      nodes,
      edges,
      vehicles,
      camps,
      orders,
      alerts,
      language: lang
    });

    const prompt = [
      `You are CommanderAgent in a disaster relief logistics control room. Write a concise Situation Report in ${LANGUAGE_NAMES[lang]} as strict JSON with keys: summary (string), keyRisks (string[]), activeDeliveries (string[]), unmetNeeds (string[]), recommendedActions (string[3]).`,
      `Scenario: ${sim.scenario}`,
      `Closed roads: ${edges.filter((e) => e.status === 'closed').map((e) => e.id).join(', ') || 'none'}`,
      `Degraded roads: ${edges.filter((e) => e.status === 'degraded').map((e) => e.id).join(', ') || 'none'}`,
      `High risk nodes: ${nodes.filter((n) => n.hazardScore >= 0.45).map((n) => `${n.name} (${Math.round(n.hazardScore * 100)}%)`).join(', ') || 'none'}`,
      `Active orders: ${deterministic.activeDeliveries.join('; ') || 'none'}`,
      `Unmet camp needs: ${deterministic.unmetNeeds.join('; ') || 'none'}`,
      `Available vehicles: ${vehicles.filter((v) => v.status === 'IDLE').length}/${vehicles.length}`
    ].join('\n');

    let finalBody = deterministic;
    let generatedBy = 'deterministic-fallback';

    if (this.gemini.isConfigured) {
      const { text, source } = await this.gemini.generateText(
        prompt,
        () => JSON.stringify(deterministic),
        { timeoutMs: 6500 }
      );
      if (source === 'gemini') {
        try {
          const cleaned = text.replace(/^```json\s*/i, '').replace(/```$/i, '').trim();
          const parsed = JSON.parse(cleaned);
          if (parsed && parsed.summary && Array.isArray(parsed.recommendedActions)) {
            finalBody = {
              summary: String(parsed.summary),
              keyRisks: Array.isArray(parsed.keyRisks) ? parsed.keyRisks.slice(0, 5) : deterministic.keyRisks,
              activeDeliveries: Array.isArray(parsed.activeDeliveries)
                ? parsed.activeDeliveries.slice(0, 8)
                : deterministic.activeDeliveries,
              unmetNeeds: Array.isArray(parsed.unmetNeeds)
                ? parsed.unmetNeeds.slice(0, 8)
                : deterministic.unmetNeeds,
              recommendedActions: parsed.recommendedActions.slice(0, 3)
            };
            generatedBy = 'gemini';
          }
        } catch {
          // Keep deterministic fallback if JSON parse fails
        }
      }
    }

    const report = {
      id: `rep-${crypto.randomUUID().slice(0, 8)}`,
      language: lang,
      scenario: sim.scenario,
      reason,
      generatedBy,
      ...finalBody,
      timestamp: new Date().toISOString()
    };

    await this.repo.addReport(report);
    await this.bus.recordAgentActivity({
      agent: this.name,
      action: 'SITUATION_REPORT_PUBLISHED',
      detail: `Published ${LANGUAGE_NAMES[lang]} briefing (${generatedBy}): ${report.summary.slice(0, 110)}...`
    });

    this.status = `Last briefing ${new Date().toLocaleTimeString('en-US', { hour12: false })}`;
    this.bus.emit('report:created', report);
    return report;
  }
}
