'use strict';
/**
 * GeoResQ AI orchestrator: runs 6 connected agents in sequence.
 * 1 Imagery Intake -> 2 Computer Vision -> 3 Damage Assessment ->
 * 4 Georeferencing -> 5 Spatial Intelligence -> 6 Emergency Response
 */
const CLASSES = ['person', 'vehicle', 'building'];
const SEVERITY = ['None', 'Low', 'Moderate', 'High', 'Critical'];
const MIME_OK = ['image/jpeg', 'image/png', 'image/webp'];
const MAX_B64 = 4_000_000;
const TARGET_ERROR_M = 10;
const M_PER_DEG = 111320;
const DISCLAIMER_SIM = 'SIMULATED / ESTIMATED coordinates - not ground-truth GPS.';

const clamp = (n, a, b) => Math.min(b, Math.max(a, n));
const num = (v, d) => (Number.isFinite(Number(v)) && v !== '' && v !== null ? Number(v) : d);

/* ---------- Agent 1: Imagery Intake ---------- */
function imageryIntake(input, { requireImage }) {
  const errors = [];
  const warnings = [];
  const m = (input && input.metadata) || {};
  if (requireImage) {
    const img = input && input.image;
    if (!img || typeof img.data !== 'string') errors.push('Image is required.');
    else {
      if (!MIME_OK.includes(img.mimeType)) errors.push('Only JPEG, PNG or WebP images are allowed.');
      if (img.data.length > MAX_B64) errors.push('Image is too large (max about 3 MB).');
      if (!/^[A-Za-z0-9+/=]+$/.test(img.data)) errors.push('Image data is not valid base64.');
    }
  }
  const userCoords = m.userSuppliedCoords === true;
  const meta = {
    lat: clamp(num(m.lat, 26.1445), -90, 90),
    lon: clamp(num(m.lon, 91.7362), -180, 180),
    altitudeM: clamp(num(m.altitudeM, 120), 1, 20000),
    focalMm: clamp(num(m.focalMm, 4.5), 0.5, 2000),
    sensorWidthMm: clamp(num(m.sensorWidthMm, 6.17), 0.5, 100),
    tiltDeg: clamp(num(m.tiltDeg, 0), 0, 60),
    imageWidth: clamp(Math.round(num(m.imageWidth, 1280)), 16, 10000),
    imageHeight: clamp(Math.round(num(m.imageHeight, 720)), 16, 10000),
    baselineBuildings: m.baselineBuildings === undefined ? null : clamp(Math.round(num(m.baselineBuildings, 0)), 0, 10000),
    coordinateSource: userCoords ? 'user-supplied' : 'simulated'
  };
  if (!userCoords) warnings.push('Coordinates are simulated defaults, not real GNSS.');
  return { valid: errors.length === 0, errors, warnings, meta, timestamp: new Date().toISOString() };
}

/* ---------- Agent 2: Computer Vision ---------- */
function normalizeDetections(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  for (const d of raw.slice(0, 60)) {
    const cls = String((d && d.class) || '').toLowerCase();
    const box = d && (d.box_2d || d.box);
    if (!CLASSES.includes(cls) || !Array.isArray(box) || box.length !== 4) continue;
    const b = box.map((v) => clamp(Math.round(Number(v)), 0, 1000));
    if (b.some(Number.isNaN) || b[0] >= b[2] || b[1] >= b[3]) continue;
    out.push({ id: out.length + 1, class: cls, box_2d: b, confidence: clamp(num(d.confidence, 0.5), 0, 1) });
  }
  return out;
}

const PROMPT = `You are a disaster-response computer vision analyst. Analyse this aerial/satellite image.
Return ONLY JSON: {"detections":[{"class":"person|vehicle|building","box_2d":[ymin,xmin,ymax,xmax],"confidence":0-1}],
"damage":{"severity":0-4,"affected_percent":0-100,"roads_blocked":true|false,"summary":"one sentence"}}.
Boxes are normalized 0-1000. severity: 0 none,1 low,2 moderate,3 high,4 critical.`;

async function geminiVision(image, apiKey) {
  const { GoogleGenAI } = require('@google/genai');
  const ai = new GoogleGenAI({ apiKey });
  const res = await ai.models.generateContent({
    model: process.env.GEMINI_MODEL || 'gemini-2.5-flash',
    contents: [{ role: 'user', parts: [{ inlineData: { mimeType: image.mimeType, data: image.data } }, { text: PROMPT }] }],
    config: { responseMimeType: 'application/json' }
  });
  return JSON.parse(res.text);
}

/* ---------- Agent 3: Damage Assessment ---------- */
function groundSampleDistance(meta) {
  return (meta.altitudeM * meta.sensorWidthMm) / (meta.focalMm * meta.imageWidth);
}
function damageAssessment(detections, meta, raw) {
  const d = raw || {};
  const sev = clamp(Math.round(num(d.severity, 0)), 0, 4);
  const pct = clamp(num(d.affected_percent, 0), 0, 100);
  const gsd = groundSampleDistance(meta);
  const frameArea = meta.imageWidth * gsd * meta.imageHeight * gsd;
  const buildings = detections.filter((x) => x.class === 'building').length;
  let change = 'Single-date image: no baseline supplied, multi-temporal change not computed.';
  let lost = null;
  if (meta.baselineBuildings !== null) {
    lost = Math.max(0, meta.baselineBuildings - buildings);
    change = `Pre-event baseline ${meta.baselineBuildings} buildings, ${buildings} still visible: ${lost} lost/submerged.`;
  }
  return {
    severity: SEVERITY[sev], severityLevel: sev, affectedPercent: pct,
    affectedAreaSqM: Math.round((frameArea * pct) / 100), roadsBlocked: !!d.roads_blocked,
    summary: String(d.summary || 'No summary provided.').slice(0, 300), changeAnalysis: change, buildingsLost: lost
  };
}

/* ---------- Agent 4: Georeferencing ---------- */
function georeference(detections, meta) {
  const gsd = groundSampleDistance(meta);
  const cosLat = Math.cos((meta.lat * Math.PI) / 180) || 1e-6;
  const GNSS_ERR = 3; // assumed GNSS 1-sigma metres
  const tiltErr = meta.altitudeM * Math.tan((meta.tiltDeg * Math.PI) / 180) * 0.1;
  const uncertainty = Math.round(Math.sqrt(GNSS_ERR ** 2 + (gsd * 2) ** 2 + tiltErr ** 2) * 10) / 10;
  const located = detections.map((d) => {
    const cx = (d.box_2d[1] + d.box_2d[3]) / 2000;
    const cy = (d.box_2d[0] + d.box_2d[2]) / 2000;
    const east = (cx - 0.5) * meta.imageWidth * gsd;
    const north = (0.5 - cy) * meta.imageHeight * gsd;
    return {
      ...d,
      lat: +(meta.lat + north / M_PER_DEG).toFixed(6),
      lon: +(meta.lon + east / (M_PER_DEG * cosLat)).toFixed(6),
      uncertainty_m: uncertainty,
      coordinate_source: meta.coordinateSource
    };
  });
  return {
    detections: located,
    report: {
      gsdMetersPerPixel: +gsd.toFixed(4), estimatedMeanErrorM: uncertainty, targetM: TARGET_ERROR_M,
      meetsTarget: uncertainty <= TARGET_ERROR_M, method: 'Nadir pinhole model: GNSS + altitude + focal length + sensor width',
      disclaimer: meta.coordinateSource === 'simulated' ? DISCLAIMER_SIM : 'Estimate from supplied GNSS; accuracy not verified against ground control points.'
    }
  };
}

/* ---------- Agent 5: Spatial Intelligence ---------- */
function haversineM(a, b) {
  const R = 6371000, r = (x) => (x * Math.PI) / 180;
  const h = Math.sin(r(b.lat - a.lat) / 2) ** 2 + Math.cos(r(a.lat)) * Math.cos(r(b.lat)) * Math.sin(r(b.lon - a.lon) / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}
function spatialIntelligence(located, meta, damage) {
  const c = { lat: meta.lat, lon: meta.lon };
  const at = (dn, de) => ({ lat: +(c.lat + dn / M_PER_DEG).toFixed(6), lon: +(c.lon + de / (M_PER_DEG * Math.cos((c.lat * Math.PI) / 180))).toFixed(6) });
  const facilities = [
    { name: 'District Hospital (simulated)', type: 'hospital', ...at(900, -700) },
    { name: 'Relief Shelter A (simulated)', type: 'shelter', ...at(-600, 800) },
    { name: 'Relief Shelter B (simulated)', type: 'shelter', ...at(700, 1100) }
  ].map((f) => ({ ...f, distanceM: Math.round(haversineM(c, f)) }));
  const people = located.filter((d) => d.class === 'person').length;
  const isolated = damage.severityLevel >= 3 || damage.roadsBlocked;
  return {
    facilities,
    roads: { status: damage.roadsBlocked ? 'Blocked / flooded in affected zone' : 'Passable', accessibleRoute: damage.roadsBlocked ? 'Use elevated bypass from the north; boats for the core zone.' : 'Primary road open.' },
    isolatedZones: isolated ? [{ name: 'Core affected zone', peopleDetected: people, radiusM: Math.max(50, Math.round(Math.sqrt(Math.max(damage.affectedAreaSqM, 1) / Math.PI))) }] : [],
    note: 'Facilities are simulated placeholders; connect a real GIS/OSM layer in production.'
  };
}

/* ---------- Agent 6: Emergency Response ---------- */
function emergencyResponse(located, damage, spatial) {
  const people = located.filter((d) => d.class === 'person').length;
  const vehicles = located.filter((d) => d.class === 'vehicle').length;
  const score = clamp(damage.severityLevel * 20 + Math.min(people, 10) * 2, 0, 100);
  const actions = [];
  if (people > 0) actions.push({ priority: 1, action: `Dispatch rescue boats/teams to ${people} detected people`, why: 'Human life at risk has the highest priority.' });
  if (damage.roadsBlocked) actions.push({ priority: 2, action: 'Open an alternate access route and deploy boats for isolated zones', why: 'Roads are blocked, so ground vehicles cannot reach the core zone.' });
  const nearest = [...spatial.facilities].sort((a, b) => a.distanceM - b.distanceM)[0];
  actions.push({ priority: 3, action: `Stage medical unit and supplies near ${nearest.name} (${nearest.distanceM} m)`, why: 'Closest facility minimises evacuation time.' });
  if (vehicles > 0) actions.push({ priority: 4, action: `Inspect ${vehicles} stranded vehicle(s) for occupants`, why: 'Vehicles in flood water may hold trapped people.' });
  return {
    priorityScore: score, level: score >= 70 ? 'CRITICAL' : score >= 40 ? 'HIGH' : 'MODERATE', actions,
    resources: { rescueBoats: Math.max(1, Math.ceil(people / 4)), medicalTeams: damage.severityLevel >= 3 ? 2 : 1, foodWaterKits: Math.max(20, people * 10) },
    reasoning: `Priority ${score}/100 from severity "${damage.severity}", ${people} people, roads ${damage.roadsBlocked ? 'blocked' : 'open'}.`
  };
}

/* ---------- Orchestrator ---------- */
function agentCard(name, summary) { return { name, status: 'done', summary }; }

function assemble(intake, rawVision, mode) {
  const meta = intake.meta;
  const base = normalizeDetections(rawVision.detections);
  const damage = damageAssessment(base, meta, rawVision.damage);
  const geo = georeference(base, meta);
  const spatial = spatialIntelligence(geo.detections, meta, damage);
  const response = emergencyResponse(geo.detections, damage, spatial);
  return {
    mode, timestamp: intake.timestamp, center: { lat: meta.lat, lon: meta.lon },
    image: { width: meta.imageWidth, height: meta.imageHeight },
    warnings: intake.warnings, detections: geo.detections, damage, georeferencing: geo.report, spatial, response,
    agents: [
      agentCard('1. Imagery Intake Agent', `Validated input. Coordinates: ${meta.coordinateSource}.`),
      agentCard('2. Computer Vision Agent', `${base.length} objects detected (people, vehicles, buildings).`),
      agentCard('3. Damage Assessment Agent', `Severity ${damage.severity}, ~${damage.affectedAreaSqM} sq m affected.`),
      agentCard('4. Georeferencing Agent', `Est. error ${geo.report.estimatedMeanErrorM} m vs ${TARGET_ERROR_M} m target: ${geo.report.meetsTarget ? 'PASS' : 'FAIL'}.`),
      agentCard('5. Spatial Intelligence Agent', `${spatial.facilities.length} facilities, ${spatial.isolatedZones.length} isolated zone(s).`),
      agentCard('6. Emergency Response Agent', `${response.level} priority, ${response.actions.length} actions.`)
    ]
  };
}

const SAMPLE_VISION = {
  detections: [
    { class: 'person', box_2d: [520, 300, 600, 340], confidence: 0.91 },
    { class: 'person', box_2d: [610, 360, 680, 395], confidence: 0.87 },
    { class: 'person', box_2d: [300, 700, 370, 735], confidence: 0.82 },
    { class: 'vehicle', box_2d: [650, 560, 740, 690], confidence: 0.89 },
    { class: 'vehicle', box_2d: [200, 100, 280, 230], confidence: 0.78 },
    { class: 'building', box_2d: [120, 380, 330, 560], confidence: 0.95 },
    { class: 'building', box_2d: [400, 600, 610, 800], confidence: 0.93 },
    { class: 'building', box_2d: [430, 60, 620, 250], confidence: 0.9 }
  ],
  damage: { severity: 3, affected_percent: 62, roads_blocked: true, summary: 'Widespread flooding; roads submerged and several buildings surrounded by water.' }
};

function runSample() {
  const intake = imageryIntake({ metadata: { baselineBuildings: 5 } }, { requireImage: false });
  const result = assemble(intake, SAMPLE_VISION, 'SAMPLE SIMULATION DATA');
  result.warnings.push('Sample Simulation Data - not a real disaster.');
  return result;
}

async function runLive(input, { apiKey, vision = geminiVision } = {}) {
  const intake = imageryIntake(input, { requireImage: true });
  if (!intake.valid) return { error: intake.errors.join(' ') };
  const raw = await vision(input.image, apiKey);
  return assemble(intake, raw, 'LIVE GEMINI ANALYSIS');
}

module.exports = {
  imageryIntake, normalizeDetections, damageAssessment, georeference, spatialIntelligence,
  emergencyResponse, groundSampleDistance, runSample, runLive
};
