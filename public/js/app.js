const state = { data: null, role: 'coordinator', language: 'en', textLevel: 0 };

const $ = (selector) => document.querySelector(selector);
const escapeHtml = (value) => String(value ?? '').replace(/[&<>'"]/g, (ch) => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', "'":"&#39;", '"':'&quot;' }[ch]));

function toast(message) {
  const el = $('#toast'); el.textContent = message; el.classList.add('show');
  setTimeout(() => el.classList.remove('show'), 3200);
}

async function api(path, options = {}) {
  const response = await fetch(path, { ...options, headers: { 'Content-Type': 'application/json', ...(options.headers || {}) } });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body.error?.message || `Request failed (${response.status})`);
  return body;
}

function project(node) {
  const minLat = 44.55, maxLat = 46.20, minLng = -124.08, maxLng = -121.50;
  return { x: 70 + ((node.lng - minLng) / (maxLng - minLng)) * 760, y: 70 + ((maxLat - node.lat) / (maxLat - minLat)) * 420 };
}

function renderMap() {
  if (!state.data) return;
  const nodes = state.data.nodes || [];
  const edges = state.data.edges || [];
  const vehicles = state.data.vehicles || [];
  const nodeMap = new Map(nodes.map((n) => [n.id, n]));

  $('#roadLayer').innerHTML = edges.map((edge) => {
    const a = project(nodeMap.get(edge.from) || {}); const b = project(nodeMap.get(edge.to) || {});
    return `<line class="road ${edge.status}" x1="${a.x}" y1="${a.y}" x2="${b.x}" y2="${b.y}"><title>${escapeHtml(edge.id)}: ${escapeHtml(edge.status)}, hazard ${Math.round(edge.hazardScore * 100)}%</title></line>`;
  }).join('');

  $('#nodeLayer').innerHTML = nodes.map((node) => {
    const p = project(node); const status = node.status || 'normal';
    return `<g class="node ${status}" transform="translate(${p.x} ${p.y})"><circle r="10"><title>${escapeHtml(node.name)} — hazard ${Math.round((node.hazardScore || 0) * 100)}%</title></circle><text x="12" y="-12">${escapeHtml(node.name.replace(' Camp','').replace(' Junction',''))}</text></g>`;
  }).join('');

  $('#vehicleLayer').innerHTML = vehicles.map((vehicle) => {
    const p = project({ lat: vehicle.lat, lng: vehicle.lng });
    return `<g class="vehicle" transform="translate(${p.x} ${p.y})"><circle r="7"><title>${escapeHtml(vehicle.name)}: ${escapeHtml(vehicle.status)}</title></circle><text x="9" y="18">${escapeHtml(vehicle.name.split(' ').pop())}</text></g>`;
  }).join('');

  const activeRoutes = (state.data.orders || []).filter((o) => o.route?.pathNodes && ['IN_TRANSIT','REROUTED','DISPATCHED'].includes(o.status));
  $('#routeLayer').innerHTML = activeRoutes.map((order) => {
    const points = order.route.pathNodes.map((id) => project(nodeMap.get(id))).filter((p) => p.x && p.y).map((p) => `${p.x},${p.y}`).join(' ');
    return `<polyline class="route safe" points="${points}"><title>${escapeHtml(order.vehicleName)} — ${escapeHtml(order.status)}</title></polyline>`;
  }).join('');

  renderMapList(nodes, edges, vehicles);
}

function renderMapList(nodes, edges, vehicles) {
  $('#mapList').innerHTML = `
    <h3>Nodes</h3><ul>${nodes.map((n) => `<li>${escapeHtml(n.name)} — ${escapeHtml(n.status)}, ${Math.round(n.hazardScore * 100)}% hazard</li>`).join('')}</ul>
    <h3>Roads</h3><ul>${edges.map((e) => `<li>${escapeHtml(e.id)} — ${escapeHtml(e.status)}, ${Math.round(e.hazardScore * 100)}% hazard</li>`).join('')}</ul>
    <h3>Vehicles</h3><ul>${vehicles.map((v) => `<li>${escapeHtml(v.name)} — ${escapeHtml(v.status)} at ${escapeHtml(v.currentNodeId)}</li>`).join('')}</ul>`;
}

function renderStats() {
  const data = state.data || {}; const orders = data.orders || []; const camps = data.camps || []; const vehicles = data.vehicles || [];
  const active = orders.filter((o) => ['PLANNED','DISPATCHED','IN_TRANSIT','REROUTED','HELD'].includes(o.status)).length;
  const unmet = camps.reduce((sum, camp) => sum + (camp.needs || []).reduce((n, need) => n + need.quantity, 0), 0);
  const idle = vehicles.filter((v) => v.status === 'IDLE').length;
  const risks = (data.nodes || []).filter((n) => n.hazardScore >= 0.44).length;
  animateCounter('#activeCount', active); animateCounter('#unmetCount', unmet); animateCounter('#vehicleCount', idle); animateCounter('#riskCount', risks);
}

function animateCounter(selector, target) {
  const el = $(selector); const start = Number(el.textContent) || 0;
  if (document.body.classList.contains('reduce-motion') || window.matchMedia('(prefers-reduced-motion: reduce)').matches) { el.textContent = target; return; }
  const duration = 300; const began = performance.now();
  const frame = (now) => { const p = Math.min(1, (now - began) / duration); el.textContent = Math.round(start + (target - start) * p); if (p < 1) requestAnimationFrame(frame); };
  requestAnimationFrame(frame);
}

function renderCamps() {
  const campSelect = $('#campSelect'); const camps = state.data?.camps || [];
  campSelect.innerHTML = camps.map((camp) => `<option value="${escapeHtml(camp.id)}">${escapeHtml(camp.name)}</option>`).join('');
}

function renderWeather() {
  const nodes = (state.data?.nodes || []).slice().sort((a,b) => b.hazardScore-a.hazardScore).slice(0,6);
  $('#weatherList').innerHTML = nodes.map((node) => {
    const w = node.weather || {}; const hazard = Math.round((node.hazardScore || 0)*100);
    return `<div class="weather-row"><div><strong>${escapeHtml(node.name)}</strong><small>${escapeHtml(w.condition || 'Scoring telemetry')} · Gusts ${Math.round(w.windGustsKmh || 0)} km/h</small></div><div><strong>${hazard}%</strong><div class="weather-meter"><i style="width:${hazard}%"></i></div></div></div>`;
  }).join('');
  const scenario = state.data?.simulation?.scenario || 'NORMAL';
  $('#scenarioBadge').textContent = scenario.replace('_',' ');
  document.querySelectorAll('.scenario-button').forEach((b) => b.classList.toggle('active', b.dataset.scenario === scenario));
}

function renderAgents() {
  const statuses = state.data?.agentStatuses || [];
  $('#agentGrid').innerHTML = statuses.map((agent) => `<article class="agent-card live"><b>${escapeHtml(agent.name)}</b><span>${escapeHtml(agent.status)}</span></article>`).join('');
}

function renderAlerts() {
  const alerts = state.data?.alerts || [];
  $('#alertsFeed').innerHTML = alerts.slice(0,12).map((a) => `<article class="alert-item ${a.severity === 'critical' ? 'critical' : ''}"><strong>${escapeHtml(a.message)}</strong><small>${escapeHtml(a.source)} · ${new Date(a.timestamp).toLocaleTimeString()}</small></article>`).join('') || '<p>No alerts in this cycle.</p>';
}

function renderOrders() {
  const orders = (state.data?.orders || []).slice().sort((a,b) => b.createdAt.localeCompare(a.createdAt));
  $('#ordersList').innerHTML = orders.map((order) => `<article class="order-card">
    <div class="order-head"><div><strong>${escapeHtml(order.item)} · ${escapeHtml(order.quantity)} units</strong><small>${escapeHtml(order.campName)}${order.splitFromOrderId ? ' · Split shipment' : ''}${order.unfilledQuantity > 0 ? ` · ${escapeHtml(order.unfilledQuantity)} of ${escapeHtml(order.requestedQuantity)} requested units unfilled` : ''}</small></div><span class="order-status">${escapeHtml(order.status)}</span></div>
    <div class="timeline">${(order.timeline || []).map((t) => `<div class="timeline-item"><span>${escapeHtml(t.agent)} — ${escapeHtml(t.status)}</span><small>${escapeHtml(t.detail)}</small></div>`).join('')}</div>
  </article>`).join('') || '<p>No relief orders yet.</p>';
}

async function renderReport() {
  const el = $('#reportContent'); el.innerHTML = '<p>Loading report…</p>';
  try {
    const report = await api(`/api/report?language=${encodeURIComponent(state.language)}`);
    el.innerHTML = `<h2>${escapeHtml(report.summary)}</h2>
      <h3>Key risks</h3><ul>${report.keyRisks.map((x) => `<li>${escapeHtml(x)}</li>`).join('')}</ul>
      <h3>Active deliveries</h3><ul>${report.activeDeliveries.map((x) => `<li>${escapeHtml(x)}</li>`).join('')}</ul>
      <h3>Unmet needs</h3><ul>${report.unmetNeeds.map((x) => `<li>${escapeHtml(x)}</li>`).join('')}</ul>
      <h3>Top recommended actions</h3><ol>${report.recommendedActions.map((x) => `<li>${escapeHtml(x)}</li>`).join('')}</ol>`;
  } catch (err) { el.innerHTML = `<p>${escapeHtml(err.message)}</p>`; }
}

async function refresh() {
  state.data = await api('/api/state');
  renderCamps(); renderStats(); renderMap(); renderWeather(); renderAgents(); renderAlerts(); renderOrders();
}

async function setScenario(scenario) {
  try { await api('/api/scenario', { method:'POST', body:JSON.stringify({scenario}) }); toast(`Scenario changed to ${scenario}`); await refresh(); } catch (err) { toast(err.message); }
}

function connectSse() {
  const source = new EventSource('/api/events');
  for (const eventName of ['weather:updated','vehicle:updated','order:updated','alert:created','camp:updated','report:created','simulation:updated','world:reset','agent:log']) {
    source.addEventListener(eventName, () => refresh().catch(() => {}));
  }
  source.onerror = () => { $('#liveIndicator').style.opacity = '.55'; };
}

const tabs = Array.from(document.querySelectorAll('.tab'));

function selectTab(button, focus = false) {
  for (const tab of tabs) {
    const selected = tab === button;
    tab.classList.toggle('active', selected);
    tab.setAttribute('aria-selected', String(selected));
    tab.tabIndex = selected ? 0 : -1;
  }
  document.querySelectorAll('.view').forEach((view) => view.classList.remove('active'));
  const view = button.dataset.view;
  $(`#${view}View`).classList.add('active');
  if (focus) button.focus();
  if (view === 'report') renderReport();
}

tabs.forEach((button, index) => {
  button.addEventListener('click', () => selectTab(button));
  button.addEventListener('keydown', (event) => {
    let next = null;
    if (event.key === 'ArrowRight') next = (index + 1) % tabs.length;
    else if (event.key === 'ArrowLeft') next = (index - 1 + tabs.length) % tabs.length;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = tabs.length - 1;
    if (next === null) return;
    event.preventDefault();
    selectTab(tabs[next], true);
  });
});

$('#reliefForm').addEventListener('submit', async (event) => {
  event.preventDefault();
  const form = new FormData(event.currentTarget); const payload = Object.fromEntries(form.entries()); payload.quantity = Number(payload.quantity);
  $('#requestStatus').textContent = 'Coordinating agents…';
  try {
    const result = await api('/api/requests', { method:'POST', headers:{ 'idempotency-key': `ui-${Date.now()}` }, body:JSON.stringify(payload) });
    const order = result.order;
    const shortfall = order.unfilledQuantity > 0
      ? ` Partial fulfillment: ${order.requestedQuantity - order.unfilledQuantity} of ${order.requestedQuantity} units dispatched; ${order.unfilledQuantity} unfilled.`
      : '';
    $('#requestStatus').textContent = `Order created: ${order.status}.${shortfall}`;
    toast(order.unfilledQuantity > 0 ? `${order.unfilledQuantity} requested units remain unfilled` : 'Relief request sent to the swarm');
    await refresh();
  } catch (err) { $('#requestStatus').textContent = err.message; }
});

document.querySelectorAll('.scenario-button').forEach((button) => button.addEventListener('click', () => setScenario(button.dataset.scenario)));
$('#speedSelect').addEventListener('change', async (event) => { await api('/api/controls',{method:'POST',body:JSON.stringify({simSpeed:Number(event.target.value)})}).catch((err)=>toast(err.message)); });
$('#demoButton').addEventListener('click', async () => { try { await api('/api/demo',{method:'POST',body:'{}'}); toast('60-second demo started'); } catch (err) { toast(err.message); } });
$('#listViewToggle').addEventListener('click', (event) => { const active = $('#mapList').classList.toggle('hidden') === false; $('#regionMap').classList.toggle('hidden', active); event.currentTarget.setAttribute('aria-pressed', String(active)); event.currentTarget.textContent = active ? 'Map view' : 'Text / list view'; });
$('#contrastToggle').addEventListener('click', (event) => { document.body.classList.toggle('high-contrast'); event.currentTarget.setAttribute('aria-pressed', String(document.body.classList.contains('high-contrast'))); });
$('#textToggle').addEventListener('click', () => { state.textLevel=(state.textLevel+1)%3; document.body.classList.toggle('large-text',state.textLevel===1); document.body.classList.toggle('extra-large-text',state.textLevel===2); $('#textToggle').textContent=['A+','A++','A'][state.textLevel]; });
async function applyLanguage(language) {
  document.documentElement.lang = language;
  try {
    const response = await fetch(`/i18n/${language}.json`);
    if (!response.ok) return;
    const dictionary = await response.json();
    document.querySelectorAll('[data-i18n]').forEach((el) => {
      const value = dictionary[el.dataset.i18n];
      if (value) el.textContent = value;
    });
  } catch {
    // Keep current labels if the translation file cannot be loaded.
  }
}

$('#roleSelect').addEventListener('change',(event)=>{state.role=event.target.value; toast(`${event.target.value} view selected`);});
$('#languageSelect').addEventListener('change',(event)=>{state.language=event.target.value; applyLanguage(state.language); api('/api/controls',{method:'POST',body:JSON.stringify({language:state.language})}).catch(()=>{}); renderReport();});
$('#motionToggle').addEventListener('click', (event) => {
  const reduced = document.body.classList.toggle('reduce-motion');
  event.currentTarget.setAttribute('aria-pressed', String(reduced));
  toast(reduced ? 'Reduced motion on' : 'Reduced motion off');
});
$('#readReport').addEventListener('click', () => { if (!('speechSynthesis' in window)) return toast('Text-to-speech is not available'); speechSynthesis.cancel(); speechSynthesis.speak(new SpeechSynthesisUtterance($('#reportContent').innerText)); });

const VOICE_ERRORS = {
  'not-allowed': 'Microphone permission was denied. Allow microphone access and try again.',
  'service-not-allowed': 'Microphone access is blocked by the browser. Check your permissions.',
  'audio-capture': 'No microphone was found. Connect a microphone and try again.',
  'no-speech': 'No speech was detected. Press the button and speak clearly.',
  network: 'Speech recognition needs a network connection. Try again when online.',
  aborted: 'Voice input stopped.'
};

const ITEM_WORDS = {
  water: ['water', 'पानी', 'నీరు'],
  food: ['food', 'खाना', 'भोजन', 'ఆహారం'],
  medicine: ['medicine', 'medicines', 'दवा', 'दवाई', 'మందు', 'మందులు'],
  blankets: ['blanket', 'blankets', 'कंबल', 'దుప్పటి', 'దుప్పట్లు'],
  fuel: ['fuel', 'ईंधन', 'ఇంధనం']
};

function parseVoiceRequest(transcript) {
  const text = transcript.toLowerCase();
  const camps = state.data?.camps || [];

  let item = null;
  for (const [value, words] of Object.entries(ITEM_WORDS)) {
    if (words.some((word) => text.includes(word))) { item = value; break; }
  }

  const quantity = Number.parseInt(text.match(/(\d+)/)?.[1] || '', 10);

  let camp = null;
  for (const candidate of camps) {
    const name = candidate.name.toLowerCase();
    if (text.includes(name) || name.split(/[\s.]+/).some((part) => part.length > 4 && text.includes(part))) {
      camp = candidate;
      break;
    }
  }

  if (!item) throw new Error('Could not identify a supply. Say one of: water, food, medicine, blankets or fuel.');
  if (!Number.isFinite(quantity) || quantity < 1) throw new Error('Could not identify a quantity. Say a number, for example “100 water”.');
  if (!camp) throw new Error('Could not identify a camp. Say a camp name, for example Tillamook or Newport.');
  return { item, quantity: Math.min(quantity, 10000), camp };
}

function setupVoiceInput() {
  const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  const button = $('#voiceButton');
  const status = $('#voiceStatus');
  if (!Recognition) {
    button.hidden = true;
    return;
  }
  button.hidden = false;
  let recognition = null;

  button.addEventListener('click', () => {
    if (recognition) {
      recognition.stop();
      return;
    }
    recognition = new Recognition();
    recognition.lang = state.language === 'hi' ? 'hi-IN' : state.language === 'te' ? 'te-IN' : 'en-US';
    recognition.interimResults = false;
    recognition.continuous = false;
    recognition.maxAlternatives = 1;

    recognition.onstart = () => {
      button.setAttribute('aria-pressed', 'true');
      status.textContent = 'Listening… for example: “100 water for Tillamook”.';
    };
    recognition.onresult = (event) => {
      const transcript = event.results?.[0]?.[0]?.transcript?.trim() || '';
      try {
        const parsed = parseVoiceRequest(transcript);
        $('#campSelect').value = parsed.camp.id;
        $('#reliefForm [name="item"]').value = parsed.item;
        $('#reliefForm [name="quantity"]').value = String(parsed.quantity);
        status.textContent = `Heard “${transcript}”. Set ${parsed.quantity} ${parsed.item} for ${parsed.camp.name}. Review and submit.`;
      } catch (err) {
        status.textContent = `Heard “${transcript || 'nothing'}”. ${err.message}`;
      }
    };
    recognition.onerror = (event) => {
      status.textContent = VOICE_ERRORS[event.error] || `Voice input stopped: ${event.error || 'unknown error'}.`;
    };
    recognition.onend = () => {
      recognition = null;
      button.setAttribute('aria-pressed', 'false');
    };
    try {
      recognition.start();
    } catch {
      recognition = null;
      status.textContent = 'Voice input could not start. Check microphone permissions.';
    }
  });
}

setupVoiceInput();
applyLanguage(state.language);
refresh().then(connectSse).catch((err) => toast(`Could not load operations: ${err.message}`));
