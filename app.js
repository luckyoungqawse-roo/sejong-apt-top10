const $ = id => document.getElementById(id);
const KIND = {sale: '매매', jeonse: '전세', wolse: '월세'};
const state = {kind: 'sale', preset: 'month', from: '', to: '', seq: '', moved: false, dong: '', apt: ''};
let topNo = 0, detailNo = 0, topItems = [], markers = [], poiLayer, map;

// ---------- 공통 ----------
function h(tag, props = {}, ...kids) { // 외부 자료는 항상 글자로만 넣는다
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) k in n ? n[k] = v : n.setAttribute(k, v);
  n.append(...kids.flat().filter(k => k !== null && k !== undefined && k !== false));
  return n;
}
function svg(tag, attrs = {}, label) {
  const n = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
  if (label !== undefined) n.textContent = label;
  return n;
}
const won = v => { // 만원 단위 -> "5억 3,000만"
  v = Math.round(v);
  const e = Math.floor(v / 10000), m = v % 10000;
  return [e && e + '억', (m || !e) && m.toLocaleString() + '만'].filter(Boolean).join(' ');
};
const money = (kind, price, monthly) => kind === 'wolse' ? `${won(price)} / ${Math.round(monthly).toLocaleString()}만` : won(price);
const dist = m => m < 1000 ? `${m}m` : `${(m / 1000).toFixed(1)}km`;
const walk = m => { const t = Math.max(1, Math.round(m * 1.3 / 67)); return t <= 40 ? `도보 약 ${t}분` : '차량 이동'; };
const iso = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const day = s => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
const shift = (s, n) => { const d = day(s); d.setDate(d.getDate() + n); return iso(d); };
const dots = s => s.replaceAll('-', '.');
const TODAY = window.STATIC?.today || iso(new Date()); // 공개용 페이지는 저장한 날이 기준이다

async function api(path, params) {
  if (window.STATIC) return STATIC.api(path, params);
  try { return await (await fetch(`${path}?${new URLSearchParams(params)}`)).json(); }
  catch { return {error: '서버에 연결하지 못했습니다. server.py가 실행 중인지 확인하세요.'}; }
}
function tip(node, text) {
  node.addEventListener('mousemove', e => {
    const t = $('tip'); t.textContent = text; t.hidden = false;
    t.style.left = Math.max(8, Math.min(e.clientX + 14, innerWidth - t.offsetWidth - 8)) + 'px';
    t.style.top = Math.max(8, Math.min(e.clientY + 14, innerHeight - t.offsetHeight - 8)) + 'px';
  });
  node.addEventListener('mouseleave', () => $('tip').hidden = true);
  return node;
}
function table(head, rows, numeric = []) {
  const cls = i => ({className: numeric.includes(i) ? 'n' : ''});
  return h('div', {className: 'scroll', tabIndex: 0}, h('table', {},
    h('thead', {}, h('tr', {}, head.map((t, i) => h('th', cls(i), t)))),
    h('tbody', {}, rows.map(r => h('tr', {}, r.map((c, i) => h('td', cls(i), String(c))))))));
}

// ---------- 조회 조건과 달력 ----------
function press(attr, value) {
  document.querySelectorAll(`[data-${attr}]`).forEach(b => b.setAttribute('aria-pressed', b.dataset[attr] === value));
}
let calMonth, calStart = '';
function openCalendar(open) {
  $('calendar').hidden = !open;
  document.querySelector('[data-preset=custom]').setAttribute('aria-expanded', open);
  if (open) { calMonth = day(state.to || TODAY); calMonth.setDate(1); calStart = ''; drawCalendar(); }
}
function drawCalendar() {
  const y = calMonth.getFullYear(), m = calMonth.getMonth();
  const nav = (t, label, n) => h('button', {type: 'button', ariaLabel: label,
    onclick: () => { calMonth = new Date(y, m + n, 1); drawCalendar(); }}, t);
  const cells = [...'일월화수목금토'].map(t => h('span', {}, t));
  for (let i = 0; i < new Date(y, m, 1).getDay(); i++) cells.push(h('span'));
  const from = calStart || state.from, to = calStart || state.to;
  for (let d = 1; d <= new Date(y, m + 1, 0).getDate(); d++) {
    const s = iso(new Date(y, m, d));
    cells.push(h('button', {type: 'button', disabled: s > TODAY, ariaLabel: dots(s), onclick: () => pick(s),
      className: s === from || s === to ? 'end' : s > from && s < to ? 'in' : ''}, String(d)));
  }
  $('calendar').replaceChildren(
    h('div', {className: 'calhead'}, nav('«', '이전 해', -12), nav('‹', '이전 달', -1), h('b', {}, `${y}년 ${m + 1}월`), nav('›', '다음 달', 1), nav('»', '다음 해', 12)),
    h('div', {className: 'cal'}, cells),
    h('p', {className: 'sub', id: 'calHint'}, calStart ? `${dots(calStart)}부터. 끝 날짜를 누르세요.` : '시작 날짜를 누르세요. 최대 1년까지 볼 수 있습니다.'));
}
function pick(s) {
  if (!calStart) { calStart = s; return drawCalendar(); }
  const [a, b] = [calStart, s].sort();
  if ((day(b) - day(a)) / 864e5 > 365.5) {
    $('calHint').textContent = '최대 1년까지만 선택할 수 있습니다. 끝 날짜를 다시 누르세요.';
    return;
  }
  Object.assign(state, {preset: 'custom', from: a, to: b});
  openCalendar(false); loadTop();
}
function move(dir) {
  const n = Math.round((day(state.to) - day(state.from)) / 864e5) + 1;
  let to = shift(state.to, dir * n);
  if (to > TODAY) to = TODAY;
  Object.assign(state, {from: shift(to, 1 - n), to, moved: true});
  loadTop();
}

// ---------- TOP10 ----------
async function loadTop() {
  const no = ++topNo;
  press('kind', state.kind); press('preset', state.preset);
  $('topTitle').textContent = `${state.dong || '세종시'} 실거래가 ${KIND[state.kind]} TOP10`;
  $('topMsg').textContent = '실거래가를 불러오는 중입니다.';
  const q = {kind: state.kind, sort: $('sort').value, preset: state.preset, dong: state.dong};
  if (state.preset === 'custom' || state.moved) Object.assign(q, {from: state.from, to: state.to});
  const r = await api('/api/top', q);
  if (no !== topNo) return;
  topItems = r.items || [];
  if (r.error) {
    $('topMsg').textContent = r.error; $('topSub').textContent = ''; $('top').replaceChildren();
    drawPins(); return state.apt ? select(state.apt) : clearDetail();
  }
  Object.assign(state, {from: r.from, to: r.to});
  $('rangeText').textContent = r.from === r.to ? dots(r.from) : `${dots(r.from)} ~ ${dots(r.to)}`;
  $('next').disabled = r.to >= TODAY;
  const wolse = state.kind === 'wolse', byCount = $('sort').value === 'count';
  const avg = wolse ? `평균 보증금 ${won(r.avg)}, 월 ${Math.round(r.avgMonthly)}만` : `평균 ${won(r.avg)}`;
  $('topSub').textContent = r.total ? `${r.complexes}개 단지에서 ${r.total.toLocaleString()}건 거래, ${avg}` : '';
  $('topMsg').textContent = topItems.length ? '' : '이 기간에 신고된 거래가 없습니다. 기간을 넓혀 보세요.';
  const val = g => byCount ? g.count : wolse ? g.monthly : g.price;
  const max = Math.max(...topItems.map(val), 1);
  const amounts = topItems.map(g => wolse ? g.monthly : g.price).sort((a, b) => a - b), mid = amounts[amounts.length >> 1];
  const odd = g => topItems.length >= 5 && (wolse ? g.monthly : g.price) > mid * 3; // 신고 때 잘못 적은 금액일 수 있다
  $('top').replaceChildren(...topItems.map((g, i) => h('li', {}, h('button', {type: 'button', onclick: () => choose(g.seq), 'data-seq': g.seq},
    h('span', {className: 'rank'}, String(i + 1)),
    h('span', {className: 'nm'}, g.apt, h('small', {}, `${g.dong}, ${g.area.toFixed(0)}㎡, ${g.floor}층, ${dots(g.date)}`), odd(g) && h('small', {className: 'odd'}, '⚠ 다른 거래와 차이가 큰 신고 금액, 확인 필요')),
    h('span', {className: 'vl'}, money(state.kind, g.price, g.monthly), h('small', {}, `${wolse ? '보증금 / 월세, ' : ''}거래 ${g.count}건`)),
    h('span', {className: 'track'}, h('span', {className: 'bar', style: `width:${val(g) / max * 100}%`}))))));
  drawPins();
  state.apt || topItems.length ? select(state.apt || topItems[0].seq) : clearDetail();
}

// ---------- 지도 ----------
function initMap() {
  if (!window.L) { $('map').textContent = '지도를 불러오지 못했습니다. 인터넷 연결을 확인하세요.'; return; }
  map = L.map('map', {scrollWheelZoom: false, zoomAnimation: false}).setView([36.5, 127.27], 13);
  if (window.STATIC && !location.hostname.endsWith('.github.io')) STATIC.base(map);
  else L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {maxZoom: 19, attribution: '© OpenStreetMap 기여자'}).addTo(map);
  poiLayer = L.layerGroup().addTo(map);
  new ResizeObserver(() => map.invalidateSize()).observe($('map'));
}
function drawPins() {
  if (!map) return;
  markers.forEach(m => m.remove()); poiLayer.clearLayers(); markers = [];
  topItems.forEach((g, i) => {
    if (!g.pos) return;
    const icon = L.divIcon({className: 'pin', html: String(i + 1), iconSize: [28, 28]});
    const m = L.marker([g.pos.lat, g.pos.lon], {title: g.apt, icon}).addTo(map).on('click', () => choose(g.seq));
    m.seq = g.seq; markers.push(m);
  });
}
function focusPin() {
  const g = topItems.find(x => x.seq === state.seq);
  $('mapNote').textContent = !g ? '' : !g.pos ? `${g.apt}의 위치를 찾지 못했습니다.`
    : `${g.apt}${g.pos.exact ? '' : ' (같은 도로의 가까운 번지로 표시한 대략적인 위치)'}. 보라색 점은 종류별로 가장 가까운 생활시설입니다.`;
  if (!map) return;
  map.closePopup();
  markers.forEach(m => {
    const on = m.seq === state.seq;
    m.getElement().classList.toggle('on', on); m.setZIndexOffset(on ? 1000 : 0);
  });
  if (g?.pos) map.setView([g.pos.lat, g.pos.lon], 16, {animate: false});
}
function showPlace(p) {
  if (!map) return;
  map.setView([p.lat, p.lon], 16, {animate: false});
  L.popup().setLatLng([p.lat, p.lon]).setContent(h('span', {}, `${p.name} (${dist(p.m)})`)).openOn(map);
  $('map').scrollIntoView({behavior: 'smooth', block: 'center'});
}

// ---------- 선택한 아파트 ----------
function choose(seq) { state.apt = ''; $('apt').value = ''; select(seq); } // TOP10이나 지도에서 고르면 아파트별 선택은 푼다
function clearDetail() { detailNo++; state.seq = ''; $('detail').replaceChildren(); focusPin(); }
async function select(seq) {
  const no = ++detailNo;
  state.seq = seq;
  document.querySelectorAll('#top button').forEach(b => b.setAttribute('aria-pressed', b.dataset.seq === seq));
  focusPin(); poiLayer?.clearLayers();
  $('detail').replaceChildren(h('section', {className: 'card', role: 'status'}, '아파트 정보를 불러오는 중입니다.'));
  const r = await api('/api/detail', {seq, to: state.to});
  if (no !== detailNo) return;
  if (r.error) return $('detail').replaceChildren(h('section', {className: 'card'}, r.error));
  $('detail').replaceChildren(aptCard(r), infraCard(r), marketCard(r));
  if (!map) return;
  if (!topItems.some(g => g.seq === seq)) { // 순위 밖의 아파트도 지도에 표시한다
    $('mapNote').textContent = r.pos ? `${r.apt.apt}. 보라색 점은 종류별로 가장 가까운 생활시설입니다.` : `${r.apt.apt}의 위치를 찾지 못했습니다.`;
    if (r.pos) {
      map.setView([r.pos.lat, r.pos.lon], 16, {animate: false});
      L.marker([r.pos.lat, r.pos.lon], {title: r.apt.apt, zIndexOffset: 1000, icon: L.divIcon({className: 'pin on', html: '●', iconSize: [38, 38]})}).addTo(poiLayer);
    }
  }
  for (const c of r.infra) {
    const p = c.items[0];
    if (p && p.m < 2000) L.circleMarker([p.lat, p.lon], {radius: 6, color: '#fff', weight: 2, fillColor: '#6a4ce2', fillOpacity: 1})
      .bindTooltip(h('span', {}, `${c.name}: ${p.name} (${dist(p.m)})`)).addTo(poiLayer);
  }
}
function aptCard(r) {
  const a = r.apt, k = r.kapt.info || {}, ok = r.kapt.status === 'ok';
  const num = v => Number(v) ? Number(v).toLocaleString() : '';
  const ymd = v => /^\d{8}$/.test(v || '') ? `${v.slice(0, 4)}.${v.slice(4, 6)}.${v.slice(6)}` : v;
  const homes = Number(k.kaptdaCnt) || 0, cars = (Number(k.kaptdPcnt) || 0) + (Number(k.kaptdPcntu) || 0);
  const wait = ok ? '자료 없음' : {missing: 'K-apt 미등록', need: '활용신청 후 표시'}[r.kapt.status] || '불러오지 못함';
  const fact = (name, value, empty = wait) => h('div', {}, h('dt', {}, name), h('dd', {className: value ? '' : 'wait'}, value || empty));
  const n = r.counts, sizes = r.areas.map(x => x.area);
  const facts = [
    ['주소', `세종시 ${a.dong} ${a.jibun}`],
    ['도로명', a.road, '자료 없음'],
    ['건축년도', a.built && `${a.built}년 (${new Date().getFullYear() - a.built}년 지남)`, '자료 없음'],
    ['거래된 전용면적', sizes.length > 1 ? `${sizes[0]}~${sizes.at(-1)}㎡` : `${sizes[0]}㎡`],
    ['거래 확인 최고층', r.maxFloor && `${r.maxFloor}층`, '자료 없음'],
    ['최근 거래', `매매 ${n.sale || 0}, 전세 ${n.jeonse || 0}, 월세 ${n.wolse || 0}건`],
    ['전세가율', r.ratio && `약 ${r.ratio}%`, '비교할 거래 없음'],
    ['준공일(사용승인)', ymd(k.kaptUsedate)],
    ['입주일', k.kaptUsedate && `${ymd(k.kaptUsedate)} 이후`],
    ['세대수', homes && `${num(homes)}세대`],
    ['동수', num(k.kaptDongCnt) && `${num(k.kaptDongCnt)}개 동`],
    ['주차대수', cars && `${num(cars)}대${homes ? ` (세대당 ${(cars / homes).toFixed(2)}대)` : ''}`],
    ['전기차 충전기', num((Number(k.groundElChargerCnt) || 0) + (Number(k.undergroundElChargerCnt) || 0))],
    ['커뮤니티·복리시설', k.welfareFacility],
    ['난방', k.codeHeatNm], ['복도 유형', k.codeHallNm], ['시공사', k.kaptBcompany], ['시행사', k.kaptAcompany],
    ['승강기', num(k.kaptdEcnt) && `${num(k.kaptdEcnt)}대`],
    ['CCTV', num(k.kaptdCccnt) && `${num(k.kaptdCccnt)}대`],
    ['관리방식', k.codeMgrNm], ['관리사무소', k.kaptTel]];
  const link = (href, text) => h('a', {href, target: '_blank', rel: 'noopener'}, text);
  const fee = h('div', {}, h('dt', {}, '관리비'), h('dd', {}, link('https://www.k-apt.go.kr', 'K-apt에서 조회')));
  const cell = (x, kind) => x[kind] ? `${money(kind, x[kind].avg, x[kind].monthly)} (${x[kind].n}건)` : '-';
  return h('section', {className: 'card'},
    h('div', {className: 'head'}, h('div', {}, h('h2', {}, a.apt), h('p', {className: 'sub'}, `${dots(r.from)} ~ ${dots(r.to)} 실거래 기준`)),
      r.pos && link(`https://map.kakao.com/link/map/${encodeURIComponent(a.apt)},${r.pos.lat},${r.pos.lon}`, '카카오맵에서 보기')),
    h('dl', {className: 'facts'}, facts.filter(f => f[1] || !window.STATIC).map(f => fact(...f)), fee),
    r.kapt.status === 'need' && !window.STATIC && h('p', {className: 'notice'}, '준공일, 세대수, 주차대수, 커뮤니티 등은 공공데이터포털에서 ',
      link('https://www.data.go.kr/data/15057332/openapi.do', '공동주택 단지 목록'), ', ',
      link('https://www.data.go.kr/data/15058453/openapi.do', '공동주택 기본 정보'), ' 두 가지를 활용신청하면 이 자리에 표시됩니다.'),
    h('div', {className: 'two'},
      h('div', {}, h('h3', {}, '월별 평균 평당가 (전용 3.3㎡)'), trendChart(r.trend)),
      h('div', {}, h('h3', {}, '면적별 평균 거래가'), table(['전용면적', '매매', '전세', '월세 (보증금 / 월)'],
        r.areas.map(x => [`${x.area}㎡ (${x.pyeong}평)`, cell(x, 'sale'), cell(x, 'jeonse'), cell(x, 'wolse')]), [1, 2, 3]))),
    h('h3', {style: 'margin-top:20px'}, '최근 거래 내역'),
    table(['계약일', '종류', '전용면적', '층', '금액', '구분'],
      r.recent.map(d => [dots(d.date), KIND[d.kind], `${d.area}㎡`, d.floor, money(d.kind, d.price, d.monthly), d.contract || '-']), [2, 3, 4]));
}
function trendChart(rows) {
  const W = 560, H = 230, L0 = 58, R = 14, T = 14, B = 26;
  const vals = rows.flatMap(r => [r.sale, r.jeonse]).filter(Boolean);
  const step = [100, 200, 500, 1000, 2000, 5000].find(s => Math.max(...vals, 1) / s <= 5) || 10000;
  const top = Math.ceil(Math.max(...vals, 1) / step) * step, gap = (W - L0 - R) / Math.max(rows.length - 1, 1);
  const x = i => L0 + i * gap, y = v => T + (1 - v / top) * (H - T - B);
  const s = svg('svg', {viewBox: `0 0 ${W} ${H}`, class: 'chart', role: 'img', 'aria-label': '월별 매매와 전세 평당가 추이'});
  for (let v = 0; v <= top; v += step) {
    s.append(svg('line', {x1: L0, x2: W - R, y1: y(v), y2: y(v), stroke: 'var(--line)'}),
      svg('text', {x: L0 - 8, y: y(v) + 4, 'text-anchor': 'end', 'font-size': 11, fill: 'var(--sub)'}, v ? v.toLocaleString() + '만' : '0'));
  }
  rows.forEach((r, i) => i % 2 || s.append(svg('text', {x: x(i), y: H - 6, 'text-anchor': 'middle', 'font-size': 11, fill: 'var(--sub)'}, r.ym.slice(2).replace('-', '.'))));
  for (const [kind, color] of [['sale', 'var(--s1)'], ['jeonse', 'var(--s2)']]) {
    let d = '', pen = false; // 거래가 없는 달은 선을 잇지 않는다
    rows.forEach((r, i) => {
      if (r[kind]) { d += `${pen ? 'L' : 'M'}${x(i)} ${y(r[kind])}`; pen = true; } else pen = false;
    });
    if (d) s.append(svg('path', {d, fill: 'none', stroke: color, 'stroke-width': 2}));
    rows.forEach((r, i) => r[kind] && s.append(svg('circle', {cx: x(i), cy: y(r[kind]), r: 4, fill: color, stroke: 'var(--card)', 'stroke-width': 2})));
  }
  const cross = svg('line', {y1: T, y2: H - B, stroke: 'var(--sub)', visibility: 'hidden'});
  s.append(cross);
  rows.forEach((r, i) => {
    const hit = svg('rect', {x: x(i) - gap / 2, y: T, width: gap, height: H - T - B, fill: 'transparent'});
    const line = k => `${KIND[k]} ${r[k] ? `${won(r[k])} (${r[k + 'N']}건)` : '거래 없음'}`;
    hit.addEventListener('mouseenter', () => { cross.setAttribute('x1', x(i)); cross.setAttribute('x2', x(i)); cross.setAttribute('visibility', 'visible'); });
    hit.addEventListener('mouseleave', () => cross.setAttribute('visibility', 'hidden'));
    s.append(tip(hit, `${r.ym.replace('-', '.')}\n${line('sale')}\n${line('jeonse')}`));
  });
  const key = (color, name) => h('span', {}, h('i', {style: `background:${color}`}), name);
  return h('div', {}, h('div', {className: 'legend'}, key('var(--s1)', '매매'), key('var(--s2)', '전세')), s);
}

// ---------- 생활 인프라 ----------
function infraCard(r) {
  if (!r.pos) return h('section', {className: 'card'}, h('h2', {}, '생활 인프라'), h('p', {}, '단지 위치를 찾지 못해 표시할 수 없습니다.'));
  return h('section', {className: 'card'},
    h('div', {className: 'head'}, h('div', {}, h('h2', {}, '생활 인프라'),
      h('p', {className: 'sub'}, '단지 중심에서 잰 직선거리입니다. 도보 시간은 직선거리의 1.3배로 어림했습니다. 이름을 누르면 지도에 표시됩니다.'))),
    h('div', {className: 'infra'}, r.infra.map(c => {
      const p = c.items[0];
      if (!p) return h('div', {className: 'place'}, h('h3', {}, c.name), h('p', {className: 'sub'}, `${dist(c.limit)} 안에 없음`));
      return h('div', {className: 'place'}, h('h3', {}, c.name), h('b', {}, p.name),
        h('div', {className: 'dist'}, dist(p.m), h('small', {}, walk(p.m))),
        h('p', {className: 'sub'}, `${dist(c.limit)} 안에 ${c.count}곳`),
        h('ul', {}, c.items.map(i => h('li', {}, h('button', {type: 'button', onclick: () => showPlace(i)}, h('span', {}, i.name), h('span', {}, dist(i.m)))))));
    })));
}

// ---------- 상권 ----------
function marketCard(r) {
  const m = r.market;
  if (!m) return h('span');
  const body = h('div'), title = h('p', {className: 'sub'});
  const tabs = h('div', {className: 'tabs', role: 'group', ariaLabel: '상권 반경'},
    [300, 500, 1000].map(n => h('button', {type: 'button', value: n, onclick: () => draw(n)}, `${dist(n)} 안`)));
  const bars = rows => {
    const max = Math.max(...rows.map(x => x[1]), 1);
    return rows.map(([n, v]) => h('div', {className: 'hbar'}, h('span', {}, n), h('div', {}, h('i', {style: `width:${v / max * 100}%`})), h('b', {}, v.toLocaleString())));
  };
  function draw(n) {
    const d = m.radius[n];
    [...tabs.children].forEach(b => b.setAttribute('aria-pressed', Number(b.value) === n));
    title.textContent = `점포 ${d.total.toLocaleString()}곳, 1㎢당 ${d.density.toLocaleString()}곳 (${m.asof.slice(0, 4)}년 ${Number(m.asof.slice(4))}월 상가정보)`;
    if (!d.total) return body.replaceChildren(h('p', {}, '이 반경 안에 등록된 점포가 없습니다. 반경을 넓혀 보세요.'));
    const inside = m.stores.filter(s => s.m <= n), out = h('div'), note = h('span', {className: 'sub'});
    const type = h('select', {ariaLabel: '업종'}, h('option', {value: ''}, '모든 업종'), d.groups.map(([g]) => h('option', {value: g}, g)));
    const find = h('input', {type: 'search', placeholder: '상호나 세부 업종 검색', ariaLabel: '점포 검색'});
    const list = () => {
      const hit = inside.filter(s => (!type.value || s.l === type.value) && (s.name + ' ' + s.s).includes(find.value.trim()));
      note.textContent = `${hit.length.toLocaleString()}곳${hit.length > 200 ? ' 중 가까운 200곳' : ''}`;
      out.replaceChildren(table(['상호', '업종', '세부 업종', '도로명주소', '거리'], hit.slice(0, 200).map(s => [s.name, s.l, s.s, s.road, dist(s.m)]), [4]));
    };
    type.onchange = find.oninput = list;
    body.replaceChildren(
      h('div', {className: 'keys'}, d.keys.map(([k, v]) => h('div', {}, k, h('b', {}, v.toLocaleString())))),
      h('div', {className: 'two'}, h('div', {}, h('h3', {}, '업종별 점포 수'), bars(d.groups)), h('div', {}, h('h3', {}, '많이 있는 세부 업종 TOP10'), bars(d.details))),
      h('div', {className: 'filter stores'}, h('h3', {style: 'margin:0'}, '점포 목록'), type, find, note), h('div', {className: 'stores'}, out));
    list();
  }
  draw(500);
  return h('section', {className: 'card'}, h('div', {className: 'head'}, h('div', {}, h('h2', {}, '주변 상권'), title), tabs), body);
}

// ---------- 약도 ----------
async function sketch() {
  const o = await api('/api/office', {}), s = $('sketch');
  if (o.error) return;
  $('kakao').href = `https://map.kakao.com/link/to/${encodeURIComponent('세계로공인중개사사무소')},${o.lat},${o.lon}`;
  const W = 460, H = 360, scale = .42, kx = 111320 * Math.cos(o.lat * Math.PI / 180); // 1m = 0.42칸
  const X = lon => W / 2 + (lon - o.lon) * kx * scale, Y = lat => H / 2 - (lat - o.lat) * 110950 * scale;
  const size = {motorway: 16, trunk: 16, primary: 15, secondary: 14, tertiary: 11, residential: 6, unclassified: 6, living_street: 6, service: 3};
  const roads = o.roads.filter(r => size[r.kind]).sort((a, b) => size[a.kind] - size[b.kind]);
  const path = r => r.pts.map((p, i) => `${i ? 'L' : 'M'}${X(p[1]).toFixed(1)} ${Y(p[0]).toFixed(1)}`).join('');
  for (const edge of [true, false]) for (const r of roads) s.append(svg('path', {d: path(r), fill: 'none', 'stroke-linecap': 'round', 'stroke-linejoin': 'round',
    stroke: edge ? '#cfc7b6' : size[r.kind] >= 11 ? '#ffe08a' : '#fff', 'stroke-width': size[r.kind] + (edge ? 2 : 0)}));
  const boxes = [[W / 2 - 95, H / 2 - 62, 190, 78]];
  const label = (x, y, text, attrs = {}) => { // 겹치는 글자는 그리지 않는다
    const w = text.length * 11 + 6, b = [x - w / 2, y - 11, w, 15];
    if (b[0] < 4 || b[1] < 4 || b[0] + w > W - 4 || y > H - 6) return false;
    if (boxes.some(c => b[0] < c[0] + c[2] && c[0] < b[0] + w && b[1] < c[1] + c[3] && c[1] < b[1] + 15)) return false;
    boxes.push(b);
    s.append(svg('text', {x, y, 'text-anchor': 'middle', 'font-size': 11, fill: '#333', stroke: '#f6f3ec', 'stroke-width': 3, 'paint-order': 'stroke', ...attrs}, text));
    return true;
  };
  const done = new Set();
  for (const r of [...roads].reverse()) {
    if (!r.name || done.has(r.name)) continue;
    if (r.pts.some(p => label(X(p[1]), Y(p[0]) + 4, r.name, {'font-weight': 700, fill: '#7a5a00'}))) done.add(r.name);
  }
  const seen = new Set();
  for (const m of [...o.marks].sort((a, b) => a.bus - b.bus)) {
    const x = X(m.lon), y = Y(m.lat);
    if (seen.has(m.name) || !label(x, y - 8, m.name)) continue;
    seen.add(m.name);
    s.append(svg('circle', {cx: x, cy: y, r: 4.5, fill: m.bus ? '#257de0' : '#008a17', stroke: '#fff', 'stroke-width': 1.5}));
  }
  const cx = W / 2, cy = H / 2, red = '#c43c12';
  s.append(svg('path', {d: `M${cx} ${cy}l-9 -16h18z`, fill: red}), svg('rect', {x: cx - 88, y: cy - 50, width: 176, height: 36, rx: 8, fill: red}),
    svg('text', {x: cx, y: cy - 27, 'text-anchor': 'middle', 'font-size': 14, 'font-weight': 700, fill: '#fff'}, '세계로공인중개사사무소'),
    svg('circle', {cx, cy, r: 5, fill: red, stroke: '#fff', 'stroke-width': 2}),
    svg('text', {x: W - 20, y: 24, 'text-anchor': 'middle', 'font-size': 12, 'font-weight': 700, fill: '#333'}, '북'), svg('path', {d: `M${W - 20} 28l-5 13h10z`, fill: '#333'}),
    svg('path', {d: `M16 ${H - 16}h${100 * scale}`, stroke: '#333', 'stroke-width': 3}), svg('text', {x: 16, y: H - 22, 'font-size': 11, fill: '#333'}, '100m'));
}

// ---------- 동별, 아파트별 선택 ----------
let aptList = [];
function fillApts() {
  const groups = new Map(), ko = (a, b) => a.localeCompare(b, 'ko', {numeric: true});
  for (const a of aptList) {
    const dong = a.dong.split(' ')[0];
    if (!state.dong || state.dong === dong) groups.set(dong, [...(groups.get(dong) || []), a]);
  }
  $('apt').replaceChildren(h('option', {value: ''}, '아파트 선택'), ...[...groups].sort((x, y) => ko(x[0], y[0])).map(([dong, list]) =>
    h('optgroup', {label: dong}, list.sort((x, y) => ko(x.apt, y.apt)).map(a => h('option', {value: a.seq}, a.apt)))));
  $('apt').value = state.apt;
}
async function loadApts() {
  aptList = (await api('/api/apts', {})).items || [];
  const count = {};
  aptList.forEach(a => { const d = a.dong.split(' ')[0]; count[d] = (count[d] || 0) + 1; });
  $('dong').append(...Object.keys(count).sort((a, b) => a.localeCompare(b, 'ko')).map(d => h('option', {value: d}, `${d} (${count[d]}개 단지)`)));
  fillApts();
}
$('dong').onchange = () => { Object.assign(state, {dong: $('dong').value, apt: ''}); fillApts(); loadTop(); };
$('apt').onchange = () => {
  state.apt = $('apt').value;
  if (state.apt || topItems.length) select(state.apt || topItems[0].seq); else clearDetail();
};

// ---------- 인쇄와 PDF ----------
async function printPage(hint) {
  const title = document.title, name = document.querySelector('#detail h2')?.textContent || '';
  $('printHint').textContent = hint;
  document.body.classList.add('printing'); // 종이 너비로 다시 배치한 뒤 지도를 맞춘다
  document.title = ['세종시아파트TOP10', state.dong, name, state.to].filter(Boolean).join('_').replace(/[\\/:*?"<>|\s]+/g, '');
  const pin = topItems.find(g => g.seq === state.seq)?.pos, center = map?.getCenter();
  map?.invalidateSize({animate: false});
  if (map) map.setView(pin ? [pin.lat, pin.lon] : center, map.getZoom(), {animate: false});
  await new Promise(r => setTimeout(r, 1500));
  window.print();
  document.body.classList.remove('printing');
  document.title = title;
}
$('print').onclick = () => printPage('');
$('pdf').onclick = () => printPage("인쇄 창의 '대상(프린터)'에서 'PDF로 저장'을 고르고 저장을 누르세요.");

// ---------- 시작 ----------
document.querySelectorAll('[data-kind]').forEach(b => b.onclick = () => { state.kind = b.dataset.kind; loadTop(); });
document.querySelectorAll('[data-preset]').forEach(b => b.onclick = () => {
  if (b.dataset.preset === 'custom') return openCalendar($('calendar').hidden);
  openCalendar(false);
  Object.assign(state, {preset: b.dataset.preset, moved: false});
  loadTop();
});
$('prev').onclick = () => move(-1);
$('next').onclick = () => move(1);
$('sort').onchange = loadTop;
document.addEventListener('keydown', e => { if (e.key === 'Escape') openCalendar(false); });
document.addEventListener('click', e => {
  if (!$('calendar').hidden && e.target.isConnected && !e.target.closest('#calendar,[data-preset=custom]')) openCalendar(false);
});
initMap(); loadTop(); loadApts(); sketch();
