// 공개용 페이지에서 서버 대신 일하는 부분. build_static.py가 저장한 자료로 server.py와 같은 값을 계산한다.
window.STATIC = (() => {
  const today = document.documentElement.dataset.asof, files = {};
  const KINDS = ['sale', 'jeonse', 'wolse'];
  const load = name => files[name] ||= fetch(`data/${name}.json`).then(r => {
    if (!r.ok) throw new Error(name);
    return r.json();
  }).catch(e => { delete files[name]; throw e; });
  const mean = a => a.length ? a.reduce((s, v) => s + v, 0) / a.length : 0;
  const pad = n => String(n).padStart(2, '0');
  const iso = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const add = (s, n) => { const [y, m, d] = s.split('-').map(Number); return iso(new Date(y, m - 1, d + n)); };
  const meters = (a, b, c, d) => {
    const r = Math.PI / 180, x = (d - b) * r * Math.cos((a + c) / 2 * r);
    return 6371000 * Math.hypot(x, (c - a) * r);
  };
  const deals = async () => (await load('deals')).map(([i, k, price, monthly, area, floor, date, contract]) =>
    ({i, kind: KINDS[k], price, monthly, area, floor, date, contract}));

  async function top(q) {
    const [all, apts] = await Promise.all([deals(), load('apts')]), first = apts.from;
    const mine = all.filter(d => d.kind === q.kind && (!q.dong || apts.items[d.i].apt.dong.split(' ')[0] === q.dong));
    let from = q.from, to = q.to;
    if (!from || !to) {
      to = today; from = add(to, {day: 0, week: -6}[q.preset] ?? -29);
      if (q.preset === 'day') from = to = mine.reduce((m, d) => d.date > m ? d.date : m, add(today, -40));
    }
    if (to > today) to = today;
    if (to < first) return {error: `이 페이지에는 ${first.replaceAll('-', '.')}부터 ${today.replaceAll('-', '.')}까지의 거래가 들어 있습니다.`};
    if (from < first) from = first;
    const rows = mine.filter(d => d.date >= from && d.date <= to), groups = new Map();
    for (const d of rows) groups.has(d.i) ? groups.get(d.i).push(d) : groups.set(d.i, [d]);
    const cmp = (a, b) => q.kind === 'wolse' ? b.monthly - a.monthly || b.price - a.price : b.price - a.price;
    const items = [...groups].map(([i, ds]) => {
      const best = ds.reduce((m, d) => cmp(m, d) > 0 ? d : m), a = apts.items[i];
      return {...a.apt, pos: a.pos, price: best.price, monthly: best.monthly, area: best.area, floor: best.floor, date: best.date, count: ds.length};
    }).sort((a, b) => (q.sort === 'count' ? b.count - a.count || cmp(a, b) : cmp(a, b) || b.count - a.count) || (a.seq < b.seq ? 1 : -1)).slice(0, 10);
    return {from, to, total: rows.length, complexes: groups.size, avg: mean(rows.map(d => d.price)), avgMonthly: mean(rows.map(d => d.monthly)), items};
  }

  async function detail(q) {
    const [all, apts] = await Promise.all([deals(), load('apts')]);
    const i = apts.items.findIndex(a => a.apt.seq === q.seq), a = apts.items[i];
    const ds = all.filter(d => d.i === i).sort((x, y) => x.date < y.date ? 1 : x.date > y.date ? -1 : 0);
    const areas = [...new Set(ds.map(d => Math.round(d.area)))].sort((x, y) => x - y).map(area => {
      const row = {area, pyeong: Math.round(area / 3.305785 * 10) / 10};
      for (const k of KINDS) {
        const ks = ds.filter(d => d.kind === k && Math.round(d.area) === area);
        row[k] = ks.length ? {n: ks.length, avg: mean(ks.map(d => d.price)), monthly: mean(ks.map(d => d.monthly))} : null;
      }
      return row;
    });
    const trend = [];
    for (let [y, m] = apts.from.split('-').map(Number), end = today.slice(0, 7); `${y}-${pad(m)}` <= end; m === 12 ? (y++, m = 1) : m++) {
      const ym = `${y}-${pad(m)}`, row = {ym};
      for (const k of ['sale', 'jeonse']) {
        const ks = ds.filter(d => d.kind === k && d.date.startsWith(ym)).map(d => d.price / d.area * 3.305785);
        row[k] = ks.length ? Math.round(mean(ks)) : null; row[k + 'N'] = ks.length;
      }
      trend.push(row);
    }
    const counts = {}, ratios = areas.filter(r => r.sale && r.jeonse).map(r => r.jeonse.avg / r.sale.avg * 100);
    ds.forEach(d => counts[d.kind] = (counts[d.kind] || 0) + 1);
    const floors = ds.map(d => parseInt(d.floor)).filter(Number.isFinite);
    return {...a, from: apts.from, to: today, counts, maxFloor: floors.length ? Math.max(...floors) : null,
      ratio: ratios.length ? Math.round(mean(ratios)) : null, areas, trend, recent: ds.slice(0, 60), market: a.pos && await market(a.pos)};
  }

  async function market(pos) {
    const data = await load('shops'), near = [];
    for (const [n, l, s, road, lat, lon, keys] of data.items) {
      if (Math.abs(lat - pos.lat) > .0105 || Math.abs(lon - pos.lon) > .013) continue;
      const m = meters(pos.lat, pos.lon, lat, lon);
      if (m <= 1000) near.push({name: n, l: data.large[l], s: data.small[s], road, lat, lon, keys, m});
    }
    near.sort((a, b) => a.m - b.m);
    const tally = (rows, k) => { const c = new Map(); rows.forEach(r => c.set(r[k], (c.get(r[k]) || 0) + 1)); return [...c].sort((a, b) => b[1] - a[1]); };
    const radius = {};
    for (const r of [300, 500, 1000]) {
      const rows = near.filter(s => s.m <= r);
      radius[r] = {total: rows.length, density: Math.round(rows.length / (Math.PI * (r / 1000) ** 2)), groups: tally(rows, 'l'), details: tally(rows, 's').slice(0, 10),
        keys: data.keys.map((name, i) => [name, rows.filter(s => s.keys.includes(i)).length])};
    }
    return {asof: data.asof, radius, stores: near.map(s => ({...s, m: Math.round(s.m)}))};
  }

  async function api(path, q) {
    try {
      return await (path === '/api/top' ? top(q) : path === '/api/detail' ? detail(q)
        : path === '/api/apts' ? load('apts').then(a => ({items: a.items.map(x => x.apt)})) : load('office'));
    } catch { return {error: '자료를 불러오지 못했습니다. 페이지를 새로고침해 주세요.'}; }
  }

  // 외부 지도 그림 대신 점포, 정류장, 학교, 공원, 단지 이름으로 바탕 지도를 그린다
  async function base(map) {
    map.attributionControl.setPrefix(false).addAttribution('© OpenStreetMap 기여자, 소상공인시장진흥공단');
    map.setMinZoom(12).setMaxZoom(18);
    const [shops, places] = await Promise.all([load('shops'), load('places')]);
    const pane = map.createPane('base'); pane.style.zIndex = 250;
    const renderer = L.canvas({pane: 'base', padding: .3}), labels = L.layerGroup().addTo(map);
    const dot = (lat, lon, radius, fillColor) => L.circleMarker([lat, lon], {renderer, pane: 'base', radius, stroke: false, fillColor, fillOpacity: 1, interactive: false}).addTo(map);
    const seen = new Set();
    for (const s of shops.items) { const k = s[4] + ',' + s[5]; if (!seen.has(k)) { seen.add(k); dot(s[4], s[5], 2.5, '#b9b3a6'); } }
    const COLOR = {bus: '#5b93d6', school: '#b0791c', park: '#4c9a52', home: '#8a7f95', public: '#2f7f88'};
    for (const [t, , lat, lon] of places) if (t !== 'home') dot(lat, lon, t === 'bus' ? 2.5 : 4, COLOR[t]);
    const order = ['home', 'school', 'park', 'public', 'bus'];
    const named = places.filter(p => p[1]).sort((a, b) => order.indexOf(a[0]) - order.indexOf(b[0]));
    const draw = () => {
      labels.clearLayers();
      const z = map.getZoom(), boxes = [];
      if (z < 14) return;
      for (const [t, name, lat, lon] of named) {
        if ((t === 'bus' && z < 17) || (t !== 'home' && z < 15) || !map.getBounds().contains([lat, lon])) continue;
        const p = map.latLngToContainerPoint([lat, lon]), w = name.length * 11 + 8, b = [p.x - w / 2, p.y + (t === 'home' ? 15 : 0), w, 18];
        if (boxes.some(c => b[0] < c[0] + c[2] && c[0] < b[0] + b[2] && b[1] < c[1] + c[3] && c[1] < b[1] + b[3])) continue;
        boxes.push(b);
        const text = document.createElement('span'); text.textContent = name; text.style.color = {bus: '#2f649f', school: '#7d520b', park: '#2d6d33', home: '#4d4457', public: '#1d5f67'}[t];
        labels.addLayer(L.marker([lat, lon], {interactive: false, keyboard: false, zIndexOffset: -1000, icon: L.divIcon({className: 'place-label', html: text, iconSize: [w, 18], iconAnchor: [w / 2, t === 'home' ? -18 : -3]})}));
      }
    };
    map.on('moveend', draw); draw();
  }
  return {today, api, base};
})();
