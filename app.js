(() => {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const COLORS = { person: '#ff5d5d', vehicle: '#ffd166', building: '#4cc9f0' };
  let result = null;
  let bgImage = null;
  let map = null;

  function setStatus(msg, isError) {
    const s = $('status');
    s.textContent = msg;
    s.classList.toggle('error', Boolean(isError));
  }

  function el(tag, text, cls) {
    const e = document.createElement(tag);
    if (text !== undefined) e.textContent = text;
    if (cls) e.className = cls;
    return e;
  }

  function readMetadata(w, h) {
    const v = (id) => $(id).value;
    const meta = {
      lat: v('m-lat'), lon: v('m-lon'), altitudeM: v('m-alt'), focalMm: v('m-focal'),
      sensorWidthMm: v('m-sensor'), tiltDeg: v('m-tilt'), imageWidth: w, imageHeight: h,
      userSuppliedCoords: $('m-real').checked
    };
    if (v('m-base') !== '') meta.baselineBuildings = v('m-base');
    return meta;
  }

  async function fetchJson(url, options) {
    const res = await fetch(url, options);
    const data = await res.json().catch(() => ({ error: 'Unexpected server response.' }));
    if (!res.ok) throw new Error(data.error || 'Request failed.');
    return data;
  }

  /* ---- Input handlers ---- */
  $('btn-sample').addEventListener('click', async () => {
    setStatus('Running 6 agents on sample data...');
    try {
      bgImage = null;
      show(await fetchJson('/api/sample'));
    } catch (e) { setStatus(e.message, true); }
  });

  $('file').addEventListener('change', async (ev) => {
    const file = ev.target.files[0];
    if (!file) return;
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) return setStatus('Please choose a JPEG, PNG or WebP image.', true);
    if (file.size > 15 * 1024 * 1024) return setStatus('Image is too large (max 15 MB).', true);
    setStatus('Resizing image and asking Gemini...');
    try {
      const { dataUrl, w, h, img } = await resizeImage(file);
      bgImage = img;
      const data = await fetchJson('/api/analyze', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ image: { mimeType: 'image/jpeg', data: dataUrl.split(',')[1] }, metadata: readMetadata(w, h) })
      });
      show(data);
    } catch (e) { setStatus(e.message, true); }
  });

  function resizeImage(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = () => reject(new Error('Could not read file.'));
      reader.onload = () => {
        const img = new Image();
        img.onerror = () => reject(new Error('File is not a valid image.'));
        img.onload = () => {
          const scale = Math.min(1, 1280 / Math.max(img.width, img.height));
          const w = Math.round(img.width * scale), h = Math.round(img.height * scale);
          const c = document.createElement('canvas');
          c.width = w; c.height = h;
          c.getContext('2d').drawImage(img, 0, 0, w, h);
          resolve({ dataUrl: c.toDataURL('image/jpeg', 0.85), w, h, img });
        };
        img.src = reader.result;
      };
      reader.readAsDataURL(file);
    });
  }

  /* ---- Rendering ---- */
  function show(data) {
    result = data;
    ['sec-agents', 'sec-vis', 'sec-map', 'sec-resp', 'sec-table'].forEach((id) => { $(id).hidden = false; });
    $('banner').textContent = data.mode + (data.warnings.length ? ' | ' + data.warnings.join(' ') : '');
    const list = $('agents');
    list.replaceChildren(...data.agents.map((a) => { const li = el('li'); li.append(el('strong', a.name + ': '), a.summary); return li; }));
    drawCanvas();
    drawMap();
    setGoogleMap();
    drawSummary();
    drawTable();
    setStatus(`Analysis complete: ${data.detections.length} detections.`);
  }

  function drawCanvas() {
    const c = $('canvas'), ctx = c.getContext('2d');
    const w = result.image.width, h = result.image.height;
    c.width = w; c.height = h;
    if (bgImage) ctx.drawImage(bgImage, 0, 0, w, h);
    else {
      const g = ctx.createLinearGradient(0, 0, 0, h);
      g.addColorStop(0, '#1d4f6e'); g.addColorStop(1, '#2f6f5a');
      ctx.fillStyle = g; ctx.fillRect(0, 0, w, h);
      ctx.fillStyle = 'rgba(255,255,255,0.85)'; ctx.font = 'bold 28px sans-serif';
      ctx.fillText('SAMPLE SIMULATION DATA (synthetic scene)', 24, h - 24);
    }
    ctx.lineWidth = Math.max(2, w / 400);
    ctx.font = `bold ${Math.max(12, Math.round(w / 70))}px sans-serif`;
    for (const d of result.detections) {
      const [y1, x1, y2, x2] = d.box_2d;
      const x = (x1 / 1000) * w, y = (y1 / 1000) * h, bw = ((x2 - x1) / 1000) * w, bh = ((y2 - y1) / 1000) * h;
      ctx.strokeStyle = COLORS[d.class]; ctx.fillStyle = COLORS[d.class];
      ctx.strokeRect(x, y, bw, bh);
      const label = `${d.class} ${(d.confidence * 100).toFixed(0)}%`;
      const tw = ctx.measureText(label).width + 8;
      ctx.fillRect(x, Math.max(0, y - 20), tw, 20);
      ctx.fillStyle = '#000'; ctx.fillText(label, x + 4, Math.max(14, y - 5));
    }
  }

  $('btn-png').addEventListener('click', () => {
    $('canvas').toBlob((blob) => download(blob, 'georesq-annotated.png'), 'image/png');
  });

  function drawMap() {
    if (!window.L) return setStatus('Map library failed to load (check internet).', true);
    if (map) map.remove();
    const { lat, lon } = result.center;
    map = L.map('map').setView([lat, lon], 15);
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '&copy; OpenStreetMap contributors' }).addTo(map);
    const zone = result.spatial.isolatedZones[0];
    const radius = zone ? zone.radiusM : Math.max(50, Math.round(Math.sqrt(result.damage.affectedAreaSqM / Math.PI)));
    L.circle([lat, lon], { radius, color: '#ff5d5d', fillOpacity: 0.15 }).addTo(map).bindPopup('Affected zone (estimated)');
    for (const d of result.detections) {
      L.circleMarker([d.lat, d.lon], { radius: 6, color: COLORS[d.class], fillOpacity: 0.9 }).addTo(map)
        .bindPopup(`${d.class} #${d.id} (${(d.confidence * 100).toFixed(0)}%) +/-${d.uncertainty_m} m`);
    }
    for (const f of result.spatial.facilities) {
      L.circleMarker([f.lat, f.lon], { radius: 8, color: '#7CFC00', fillOpacity: 0.9 }).addTo(map).bindPopup(`${f.name}: ${f.distanceM} m`);
    }
    $('gmaps').href = `https://www.google.com/maps?q=${lat},${lon}`;
  }

  async function setGoogleMap() {
    const { lat, lon } = result.center;
    let key = '';
    try { key = (await fetchJson('/api/config')).mapsEmbedKey; } catch (e) { key = ''; }
    $('gmap').src = key
      ? `https://www.google.com/maps/embed/v1/view?key=${encodeURIComponent(key)}&center=${lat},${lon}&zoom=16&maptype=satellite`
      : `https://maps.google.com/maps?q=${lat},${lon}&z=16&t=k&output=embed`;
  }

  function card(title, lines) {
    const d = el('div', undefined, 'card');
    d.append(el('h3', title));
    lines.forEach((l) => d.append(el('p', l)));
    return d;
  }

  function drawSummary() {
    const r = result, g = r.georeferencing, dm = r.damage;
    const cards = el('div', undefined, 'cards');
    cards.append(
      card('Damage Assessment', [`Severity: ${dm.severity}`, `Affected area: ${dm.affectedAreaSqM} sq m (${dm.affectedPercent}%)`, dm.summary, dm.changeAnalysis]),
      card('Georeferencing', [`GSD: ${g.gsdMetersPerPixel} m/pixel`, `Est. mean error: ${g.estimatedMeanErrorM} m (target <= ${g.targetM} m): ${g.meetsTarget ? 'PASS' : 'FAIL'}`, g.method, g.disclaimer]),
      card('Spatial Intelligence', [`Roads: ${r.spatial.roads.status}`, r.spatial.roads.accessibleRoute, ...r.spatial.facilities.map((f) => `${f.name}: ${f.distanceM} m`), r.spatial.note]),
      card(`Emergency Response: ${r.response.level} (${r.response.priorityScore}/100)`, [
        ...r.response.actions.map((a) => `P${a.priority}: ${a.action} - ${a.why}`),
        `Resources: ${r.response.resources.rescueBoats} boats, ${r.response.resources.medicalTeams} medical teams, ${r.response.resources.foodWaterKits} kits`,
        r.response.reasoning])
    );
    $('summary').replaceChildren(cards);
  }

  function drawTable() {
    $('tbody').replaceChildren(...result.detections.map((d) => {
      const tr = el('tr');
      [d.id, d.class, d.confidence.toFixed(2), `[${d.box_2d.join(', ')}]`, d.lat, d.lon, d.uncertainty_m, d.coordinate_source].forEach((v) => tr.append(el('td', String(v))));
      return tr;
    }));
  }

  /* ---- Exports ---- */
  function download(blob, name) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = name; a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  $('btn-geojson').addEventListener('click', () => {
    if (!result) return;
    const fc = {
      type: 'FeatureCollection',
      features: result.detections.map((d) => ({
        type: 'Feature', geometry: { type: 'Point', coordinates: [d.lon, d.lat] },
        properties: { id: d.id, class: d.class, confidence: d.confidence, bbox_ymin_xmin_ymax_xmax: d.box_2d, timestamp: result.timestamp, uncertainty_m: d.uncertainty_m, coordinate_source: d.coordinate_source, data_mode: result.mode }
      }))
    };
    download(new Blob([JSON.stringify(fc, null, 2)], { type: 'application/geo+json' }), 'georesq-detections.geojson');
  });

  $('btn-csv').addEventListener('click', () => {
    if (!result) return;
    const safe = (v) => { const s = String(v); return /^[=+\-@]/.test(s) ? "'" + s : s; };
    const rows = [['id', 'class', 'confidence', 'ymin', 'xmin', 'ymax', 'xmax', 'lat', 'lon', 'timestamp', 'uncertainty_m', 'coordinate_source']];
    result.detections.forEach((d) => rows.push([d.id, d.class, d.confidence, ...d.box_2d, d.lat, d.lon, result.timestamp, d.uncertainty_m, d.coordinate_source]));
    download(new Blob([rows.map((r) => r.map(safe).join(',')).join('\n')], { type: 'text/csv' }), 'georesq-detections.csv');
  });
})();
