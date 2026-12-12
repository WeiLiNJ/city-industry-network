/* 中国城市主导产业 · 产业关联网络
 * 纯原生实现，无外部依赖；data/geo.js 与 data/data.js 通过 <script> 载入，
 * 因此直接双击 index.html 即可离线运行（file:// 下不触发 fetch）。
 */
(function () {
  "use strict";

  const D = window.DATA, G = window.GEO;
  const NY = D.years.length, NC = D.cities.length, NI = D.industries.length;

  /* ============================================================ decoding */
  function b64(s) {
    const bin = atob(s);
    const a = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) a[i] = bin.charCodeAt(i);
    return a;
  }
  const maskBytes = b64(D.maskB64);
  const rcaBytes = b64(D.rcaB64);
  const LOGQ = Math.log1p(D.qMax * 100);

  const phiBytes = new Uint16Array(b64(D.phi.b64).buffer);
  const PN = D.phi.n;
  const pi = new Uint16Array(b64(D.phi.pi).buffer, 0, PN);
  const pj = new Uint16Array(b64(D.phi.pj).buffer, 0, PN);
  const PHI_MAX = D.phi.max;
  const PHI_FLOOR = D.phi.floor;

  const NPAIRS = NI * (NI - 1) / 2;
  const domAt = (y, c, i) => (maskBytes[((y * NC + c) * NI + i) >> 3] >>
    (7 - (((y * NC + c) * NI + i) & 7))) & 1;
  function rcaOf(y, c, i) {
    const q = rcaBytes[(y * NC + c) * NI + i];
    return q === 0 ? 0 : (Math.exp(((q - 1) / 254) * LOGQ) - 1) / 100;
  }

  const IND_LABEL = D.industries.map(function (r) {
    if (r[1]) return r[1];
    const grp = r[5] || r[3] || "";
    return (grp || "未分类") + "（" + r[0] + "）";
  });

  /* 城市经济复杂度 fzc（×1000 显示）与产业技术复杂度 fzp */
  const cxCityF32 = new Float32Array(b64(D.cxCity.b64).buffer);
  const cxProdF32 = new Float32Array(b64(D.cxProd.b64).buffer);
  const CX_SCALE = D.cxCity.scale || 1000;
  const cityCx = (y, c) => cxCityF32[y * NC + c] * CX_SCALE;
  const prodCx = (y, i) => cxProdF32[y * NI + i];
  // 产业技术复杂度按年度取 98 分位作为点上界，避免个别极大值压缩其余点
  const cxProdTop = [];
  for (let y = 0; y < NY; y++) {
    const a = new Float32Array(NI);
    for (let i = 0; i < NI; i++) a[i] = cxProdF32[y * NI + i];
    const s = Array.prototype.slice.call(a).sort((p, q) => p - q);
    cxProdTop.push(s[Math.floor(0.98 * (s.length - 1))] || 1);
  }

  const S = {
    yi: NY - 1,
    city: -1,
    phiT: 0.30,
    yearPhi: false,
    newOnly: false,
    allLabels: false,
    cxMap: false,
    cxProd: false,
  };
  const yearOf = yi => D.years[yi];

  /* 未勾选“连线随年份”时，网络结构与布局所用的关联度基准年份 */
  const STRUCT_YEAR = 2000;
  const STRUCT_YI = (() => {
    const k = D.years.indexOf(STRUCT_YEAR);
    return k >= 0 ? k : NY - 1;
  })();

  /* ========================================================== 地图（SVG） */
  const svg = document.getElementById("map");
  const VW = G.viewBox[0], VH = G.viewBox[1];
  svg.setAttribute("viewBox", "0 0 " + VW + " " + VH);

  const gRoot = document.createElementNS("http://www.w3.org/2000/svg", "g");
  svg.appendChild(gRoot);

  const PALETTE = ["#f1f5fa", "#d3e2f2", "#a8c8e6", "#77a4d3", "#4a7fb8", "#27598f"];
  const PALETTE_0 = "#eef1f5";

  const geo2city = {};
  D.cities.forEach(function (c, i) { if (c[4]) geo2city[c[4]] = i; });

  const pathByCity = {};
  G.features.forEach(function (f) {
    const p = document.createElementNS("http://www.w3.org/2000/svg", "path");
    p.setAttribute("d", f.d);
    p.setAttribute("class", "cty");
    const ci = geo2city[f.c4];
    if (ci === undefined) {
      p.classList.add(f.t === 3 ? "merged" : "nodata");
      p.setAttribute("fill", f.t === 3 ? "#eef1f5" : "#e7ebf0");
    } else {
      p.dataset.city = ci;
      pathByCity[ci] = p;
    }
    gRoot.appendChild(p);
  });

  const gProv = document.createElementNS("http://www.w3.org/2000/svg", "g");
  gRoot.appendChild(gProv);
  (G.provinces || []).forEach(function (p) {
    const el = document.createElementNS("http://www.w3.org/2000/svg", "path");
    el.setAttribute("d", p.d); el.setAttribute("class", "prov"); gProv.appendChild(el);
  });
  if (G.nanhai && G.nanhai.box) {
    const b = G.nanhai.box;
    const rect = document.createElementNS("http://www.w3.org/2000/svg", "rect");
    rect.setAttribute("x", b[0]); rect.setAttribute("y", b[1]);
    rect.setAttribute("width", b[2]); rect.setAttribute("height", b[3]);
    rect.setAttribute("rx", 3); rect.setAttribute("class", "insetBox");
    gRoot.appendChild(rect);
    const isl = document.createElementNS("http://www.w3.org/2000/svg", "path");
    isl.setAttribute("d", G.nanhai.islands); isl.setAttribute("class", "isl");
    gRoot.appendChild(isl);
    const jd = document.createElementNS("http://www.w3.org/2000/svg", "path");
    jd.setAttribute("d", G.nanhai.d); jd.setAttribute("class", "jd");
    gRoot.appendChild(jd);
  }

  /* ------------------------------------------------------ 分级着色 */
  function quantile(sorted, q) {
    const p = (sorted.length - 1) * q;
    const lo = Math.floor(p), hi = Math.ceil(p);
    return sorted[lo] + (sorted[hi] - sorted[lo]) * (p - lo);
  }
  const breaks = [], fillCache = [];
  for (let y = 0; y < NY; y++) {
    const vals = D.domCnt[y].filter(v => v > 0).slice().sort((a, b) => a - b);
    const uniq = [];
    [0.2, 0.4, 0.6, 0.8].forEach(function (q) {
      const v = quantile(vals, q);
      if (!uniq.length || v > uniq[uniq.length - 1]) uniq.push(v);
    });
    breaks.push(uniq);
    fillCache.push(D.cities.map(function (_, ci) {
      const v = D.domCnt[y][ci];
      if (!v) return PALETTE_0;
      let k = 0;
      while (k < uniq.length && v > uniq[k]) k++;
      return PALETTE[Math.min(k + 1, PALETTE.length - 1)];
    }));
  }

  /* 城市经济复杂度：同一套分级逻辑，换一套配色（青绿）以免与主导产业数混淆 */
  const PALETTE_CX = ["#edf7f3", "#cfeade", "#a3d7c1", "#6fbba0", "#3f9378", "#1e6a55"];
  const cxBreaks = [], cxFills = [];
  for (let y = 0; y < NY; y++) {
    const vals = [];
    for (let ci = 0; ci < NC; ci++) vals.push(cityCx(y, ci));
    vals.sort((a, b) => a - b);
    const uniq = [];
    [0.2, 0.4, 0.6, 0.8].forEach(function (q) {
      const v = quantile(vals, q);
      if (!uniq.length || v > uniq[uniq.length - 1]) uniq.push(v);
    });
    cxBreaks.push(uniq);
    cxFills.push(D.cities.map(function (_, ci) {
      const v = cityCx(y, ci);
      let k = 0;
      while (k < uniq.length && v > uniq[k]) k++;
      return PALETTE_CX[Math.min(k + 1, PALETTE_CX.length - 1)];
    }));
  }

  function paintMap() {
    const fills = (S.cxMap ? cxFills : fillCache)[S.yi];
    for (let ci = 0; ci < NC; ci++) {
      const el = pathByCity[ci];
      if (el) el.setAttribute("fill", fills[ci]);
    }
    renderLegend();
  }

  const fmtCx = v => v >= 10 ? v.toFixed(1) : v.toFixed(2);

  const mapLegendEl = document.getElementById("mapLegend");
  function renderLegend() {
    if (S.cxMap) {
      const br = cxBreaks[S.yi];
      let html = '<span class="lbl">城市经济复杂度</span>';
      let lo = null;
      for (let k = 0; k < br.length; k++) {
        html += '<span class="sw"><i class="swc" style="background:' + PALETTE_CX[k + 1] + '"></i>' +
          (lo === null ? "≤" + fmtCx(br[k]) : fmtCx(lo) + "–" + fmtCx(br[k])) + "</span>";
        lo = br[k];
      }
      html += '<span class="sw"><i class="swc" style="background:' + PALETTE_CX[PALETTE_CX.length - 1] +
        '"></i>&gt;' + fmtCx(lo) + "</span>";
      html += '<span class="sep"></span><span class="lbl">经济复杂度 f<sub>zc</sub> × 1000，五分位分级</span>';
      mapLegendEl.innerHTML = html;
      return;
    }
    const br = breaks[S.yi];
    let html = '<span class="lbl">主导产业数</span>';
    html += '<span class="sw"><i class="swc" style="background:' + PALETTE_0 + '"></i>0</span>';
    let lo = 1;
    for (let k = 0; k < br.length; k++) {
      const hi = Math.round(br[k]);
      html += '<span class="sw"><i class="swc" style="background:' + PALETTE[k + 1] + '"></i>' +
        (lo === hi ? lo : lo + "–" + hi) + "</span>";
      lo = hi + 1;
    }
    html += '<span class="sw"><i class="swc" style="background:' + PALETTE[PALETTE.length - 1] + '"></i>' + lo + "+</span>";
    html += '<span class="sep"></span><span class="lbl">RCA ≥ 1 的四位码产业个数</span>';
    mapLegendEl.innerHTML = html;
  }

  /* ---------------------------------------------------------- 视图变换 */
  const view = { k: 1, x: 0, y: 0 };
  const applyView = () => gRoot.setAttribute("transform",
    "translate(" + view.x + "," + view.y + ") scale(" + view.k + ")");
  applyView();

  const mapWrap = document.getElementById("mapWrap");
  const mapTip = document.getElementById("mapTip");

  function svgPoint(evt) {
    const r = svg.getBoundingClientRect();
    return { x: (evt.clientX - r.left) / r.width * VW, y: (evt.clientY - r.top) / r.height * VH };
  }
  const toWorld = p => ({ x: (p.x - view.x) / view.k, y: (p.y - view.y) / view.k });

  let dragging = false, dragMoved = false, lastP = null;
  svg.addEventListener("mousedown", function (e) {
    if (e.button !== 0) return;
    dragging = true; dragMoved = false; lastP = svgPoint(e);
    svg.classList.add("dragging");
  });
  window.addEventListener("mouseup", function () { dragging = false; svg.classList.remove("dragging"); });
  svg.addEventListener("mousemove", function (e) {
    if (!dragging || !lastP) return;
    const p = svgPoint(e);
    const dx = p.x - lastP.x, dy = p.y - lastP.y;
    if (Math.abs(dx) + Math.abs(dy) > 1.5) dragMoved = true;
    view.x += dx; view.y += dy; lastP = p; applyView();
  });
  svg.addEventListener("wheel", function (e) {
    e.preventDefault();
    const p = svgPoint(e), w = toWorld(p);
    view.k = Math.max(0.9, Math.min(14, view.k * Math.exp(-e.deltaY * 0.0016)));
    view.x = p.x - w.x * view.k;
    view.y = p.y - w.y * view.k;
    applyView();
  }, { passive: false });

  function zoomBy(f) {
    const cx = VW / 2, cy = VH / 2, w = toWorld({ x: cx, y: cy });
    view.k = Math.max(0.9, Math.min(14, view.k * f));
    view.x = cx - w.x * view.k; view.y = cy - w.y * view.k;
    applyView();
  }
  document.getElementById("zoomIn").onclick = () => zoomBy(1.45);
  document.getElementById("zoomOut").onclick = () => zoomBy(1 / 1.45);
  document.getElementById("zoomReset").onclick = function () {
    view.k = 1; view.x = 0; view.y = 0; applyView();
  };

  /* -------------------------------------------------------- 地图交互 */
  let hoverPath = null;
  svg.addEventListener("mouseover", function (e) {
    const t = e.target;
    if (!t.classList || !t.classList.contains("cty")) return;
    const ci = t.dataset.city === undefined ? -1 : +t.dataset.city;
    if (ci < 0) { mapTip.classList.remove("show"); return; }
    if (hoverPath) hoverPath.classList.remove("hov");
    hoverPath = t; t.classList.add("hov");
    const c = D.cities[ci], n = D.domCnt[S.yi][ci], top = D.topCode[S.yi][ci];
    const topI = top ? D.industries.findIndex(r => r[0] === top) : -1;
    mapTip.innerHTML = "<b>" + c[1] + "</b> <span class='k'>" + c[2] + "</span><br>" +
      (n ? "主导产业 <b>" + n + "</b> 个<br><span class='k'>最强：" +
        (topI >= 0 ? IND_LABEL[topI] : top) + "（" + top + "）</span>"
        : "<span class='k'>该年无 RCA≥1 的产业</span>") +
      "<br><span class='k'>经济复杂度</span> <b>" + fmtCx(cityCx(S.yi, ci)) + "</b>" +
      " <span class='k'>×1000</span>";
    mapTip.classList.add("show");
  });
  svg.addEventListener("mousemove", function (e) {
    if (!mapTip.classList.contains("show")) return;
    const r = mapWrap.getBoundingClientRect();
    mapTip.style.left = (e.clientX - r.left) + "px";
    mapTip.style.top = (e.clientY - r.top) + "px";
  });
  svg.addEventListener("mouseout", function (e) {
    if (!e.relatedTarget || !e.relatedTarget.classList || !e.relatedTarget.classList.contains("cty")) {
      mapTip.classList.remove("show");
      if (hoverPath) { hoverPath.classList.remove("hov"); hoverPath = null; }
    }
  });
  svg.addEventListener("click", function (e) {
    if (dragMoved) return;
    const ci = e.target.dataset ? e.target.dataset.city : undefined;
    if (ci !== undefined) selectCity(+ci);
  });

  /* ============================================================ 网络 */
  const canvas = document.getElementById("net");
  const ctx = canvas.getContext("2d");
  const netWrap = document.getElementById("netWrap");
  const netTip = document.getElementById("netTip");
  const netEmpty = document.getElementById("netEmpty");
  const cardEl = document.getElementById("card");
  const warnEl = document.getElementById("warn");
  const netStatsEl = document.getElementById("netStats");

  let W = 1000, H = 1000, cw = 800, ch = 600;
  const X = new Float32Array(NI), Y = new Float32Array(NI);
  const nview = { k: 1, x: 0, y: 0 };

  /* 布局：目标距离 d ∝ 1/φ，用 SMACOF 取多随机起点中的最优解 */
  const A_PHI = 12, D_MIN = 16, D_MAX = 220;
  const layoutCache = new Map();

  function buildDistances(pi2) {
    const M = new Float32Array(NI * NI).fill(D_MAX);
    const off = pi2 * PN;
    for (let p = 0; p < PN; p++) {
      const v = (phiBytes[off + p] / 65535) * PHI_MAX;
      let d = A_PHI / Math.max(v, PHI_FLOOR);
      if (d > D_MAX) d = D_MAX; else if (d < D_MIN) d = D_MIN;
      const i = pi[p], j = pj[p];
      M[i * NI + j] = d; M[j * NI + i] = d;
    }
    return M;
  }

  function rst(seed) {
    // 线性同余，固定种子保证布局可复现
    let s = seed >>> 0;
    return function () { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
  }

  function smacof(DIST, iters, seed, ox, oy) {
    const rnd = rst(seed);
    for (let i = 0; i < NI; i++) {
      const a = rnd() * 6.28318, m = 400 * Math.sqrt(rnd());
      ox[i] = m * Math.cos(a); oy[i] = m * Math.sin(a);
    }
    const x2 = new Float32Array(NI), y2 = new Float32Array(NI);
    for (let it = 0; it < iters; it++) {
      for (let i = 0; i < NI; i++) {
        let sx = 0, sy = 0;
        const xi = ox[i], yi = oy[i], row = i * NI;
        for (let j = 0; j < NI; j++) {
          if (j === i) continue;
          const dx = xi - ox[j], dy = yi - oy[j];
          const dd = Math.sqrt(dx * dx + dy * dy) || 1e-6;
          const m = DIST[row + j] / dd;
          sx += ox[j] + dx * m;
          sy += oy[j] + dy * m;
        }
        x2[i] = sx / (NI - 1); y2[i] = sy / (NI - 1);
      }
      ox.set(x2); oy.set(y2);
    }
  }

  function layoutStress(DIST, x, y) {
    let num = 0, den = 0;
    for (let i = 0; i < NI; i++) {
      const row = i * NI;
      for (let j = i + 1; j < NI; j++) {
        const d = Math.hypot(x[i] - x[j], y[i] - y[j]);
        const e = d - DIST[row + j];
        num += e * e; den += DIST[row + j] * DIST[row + j];
      }
    }
    return num / den;
  }

  function getLayout(pi2) {
    if (layoutCache.has(pi2)) return layoutCache.get(pi2);
    const DIST = buildDistances(pi2);
    let best = null, bestS = Infinity;
    const bx = new Float32Array(NI), by = new Float32Array(NI);
    const ax = new Float32Array(NI), ay = new Float32Array(NI);
    for (let s = 1; s <= 4; s++) {
      smacof(DIST, 200, s * 7919, ax, ay);
      const st = layoutStress(DIST, ax, ay);
      if (st < bestS) { bestS = st; bx.set(ax); by.set(ay); best = true; }
    }
    const out = { x: Float32Array.from(bx), y: Float32Array.from(by), stress: bestS };
    layoutCache.set(pi2, out);
    return out;
  }

  /* 把布局铺满画布：允许有限度的各向异性拉伸以便利用空间 */
  function normalizeLayout(raw) {
    let minx = Infinity, maxx = -Infinity, miny = Infinity, maxy = -Infinity;
    for (let i = 0; i < NI; i++) {
      if (raw.x[i] < minx) minx = raw.x[i];
      if (raw.x[i] > maxx) maxx = raw.x[i];
      if (raw.y[i] < miny) miny = raw.y[i];
      if (raw.y[i] > maxy) maxy = raw.y[i];
    }
    const pad = 34;
    let sx = (W - 2 * pad) / (maxx - minx || 1);
    let sy = (H - 2 * pad) / (maxy - miny || 1);
    const ratio = sx / sy;
    if (ratio > 1.75) sx = sy * 1.75; else if (ratio < 1 / 1.75) sy = sx * 1.75;
    const cx = (W - (maxx - minx) * sx) / 2, cy = (H - (maxy - miny) * sy) / 2;
    for (let i = 0; i < NI; i++) {
      X[i] = (raw.x[i] - minx) * sx + cx;
      Y[i] = (raw.y[i] - miny) * sy + cy;
    }
  }

  /* ---------------------------------------------------------- 连线 */
  let EI = new Int32Array(0), EJ = new Int32Array(0), EW = new Float32Array(0);
  let edgeYearIdx = STRUCT_YI;
  let phiMin = 0.30, phiMax = 0.5;

  function rebuildEdges() {
    edgeYearIdx = S.yearPhi ? S.yi : STRUCT_YI;
    const off = edgeYearIdx * PN;
    // φ 以 16 位定点存储，门槛也换算成同一刻度的整数比较，
    // 否则 0.05/0.10/0.35 这类整数门槛会因半个量化步长而漏掉边界产业对。
    const qThr = Math.round(S.phiT / PHI_MAX * 65535);
    const ii = [], jj = [], ww = [];
    let lo = 1, hi = 0;
    for (let p = 0; p < PN; p++) {
      const q = phiBytes[off + p];
      if (q < qThr) continue;
      const v = (q / 65535) * PHI_MAX;
      ii.push(pi[p]); jj.push(pj[p]); ww.push(v);
      if (v < lo) lo = v;
      if (v > hi) hi = v;
    }
    EI = Int32Array.from(ii); EJ = Int32Array.from(jj); EW = Float32Array.from(ww);
    phiMin = ii.length ? lo : S.phiT;
    phiMax = ii.length ? hi : S.phiT + 0.01;
    // 归一化权重，供分档绘制使用
    const span = Math.max(1e-6, phiMax - phiMin);
    for (let e = 0; e < EW.length; e++) EW[e] = (EW[e] - phiMin) / span;
    // 邻接表
    adj = [];
    for (let i = 0; i < NI; i++) adj.push([]);
    for (let e = 0; e < EI.length; e++) { adj[EI[e]].push(EJ[e]); adj[EJ[e]].push(EI[e]); }
    nbrCache.id = -1;
  }
  let adj = [];

  /* ---------------------------------------------------------- 尺寸 */
  function resizeCanvas() {
    const r = netWrap.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    cw = Math.max(200, r.width);
    ch = Math.max(200, r.height);
    canvas.width = Math.round(cw * dpr);
    canvas.height = Math.round(ch * dpr);
    canvas.style.width = cw + "px";
    canvas.style.height = ch + "px";
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const aspect = cw / ch;
    W = 1000; H = 1000 / aspect;
    if (S.city >= 0) normalizeLayout(getLayout(edgeYearIdx));
    fitView();
    draw();
  }
  function fitView() {
    nview.k = Math.min(cw / W, ch / H) * 0.97;
    nview.x = (cw - W * nview.k) / 2;
    nview.y = (ch - H * nview.k) / 2;
  }
  const toScreen = (x, y) => [x * nview.k + nview.x, y * nview.k + nview.y];
  const fromScreen = (sx, sy) => [(sx - nview.x) / nview.k, (sy - nview.y) / nview.k];

  /* ---------------------------------------------------------- 绘制 */
  const C_DOM = "#d9480f", C_MUTE = "#c3cad5", C_NEW = "#1c7ed6";
  let hover = -1, focusSet = null, labelTop = [];

  /* 点的半径（屏幕像素）。开启“技术复杂度”后，点面积与 fzp 成正比：
     r ∝ √fzp，并按当年 98 分位封顶，避免个别极值把其余点压扁。 */
  function radiusOf(i) {
    if (S.city < 0) return 2.4;
    if (S.cxProd) {
      const top = cxProdTop[S.yi] || 1;
      let t = prodCx(S.yi, i) / top;
      if (t > 1) t = 1;
      return 1.8 + 6.6 * Math.sqrt(t);
    }
    if (!domAt(S.yi, S.city, i)) return 2.4;
    const v = rcaOf(S.yi, S.city, i);
    return 4.2 + 2.4 * Math.min(1, Math.log1p(v) / Math.log(21));
  }
  function isNewEntrant(i) {
    return S.city >= 0 && S.yi + 4 < NY && !domAt(S.yi, S.city, i) && domAt(S.yi + 4, S.city, i);
  }
  function newEntrantCount() {
    if (S.city < 0 || S.yi + 4 >= NY) return null;
    let n = 0;
    for (let i = 0; i < NI; i++) if (isNewEntrant(i)) n++;
    return n;
  }
  function recomputeLabels() {
    if (S.city < 0) { labelTop = []; return; }
    const arr = [];
    for (let i = 0; i < NI; i++) if (domAt(S.yi, S.city, i)) arr.push([i, rcaOf(S.yi, S.city, i)]);
    arr.sort((a, b) => b[1] - a[1]);
    labelTop = arr.slice(0, 12).map(r => r[0]);
  }

  function draw() {
    ctx.clearRect(0, 0, cw, ch);
    if (S.city < 0) return;

    // 连线：按权重分 5 档批量描边
    const B = 5;
    ctx.lineCap = "round";
    for (let b = 0; b < B; b++) {
      const lo = b / B, hi = (b + 1) / B;
      ctx.beginPath();
      let any = false;
      for (let e = 0; e < EW.length; e++) {
        const w = EW[e];
        if (w < lo || (b < B - 1 && w >= hi)) continue;
        if (focusSet && !focusSet.has(EI[e]) && !focusSet.has(EJ[e])) continue;
        const a = toScreen(X[EI[e]], Y[EI[e]]);
        const c2 = toScreen(X[EJ[e]], Y[EJ[e]]);
        ctx.moveTo(a[0], a[1]); ctx.lineTo(c2[0], c2[1]);
        any = true;
      }
      if (!any) continue;
      const alpha = focusSet ? 0.05 + 0.45 * hi : 0.09 + 0.34 * hi;
      ctx.strokeStyle = "rgba(120,140,165," + alpha.toFixed(3) + ")";
      ctx.lineWidth = 0.35 + 1.35 * hi;
      ctx.stroke();
    }

    // 节点：先画非主导，再画主导
    const labelSet = new Set(labelTop);
    for (let pass = 0; pass < 2; pass++) {
      for (let i = 0; i < NI; i++) {
        const d = domAt(S.yi, S.city, i);
        if ((pass === 0) === !!d) continue;
        const s = toScreen(X[i], Y[i]);
        const r = radiusOf(i);
        const dim = focusSet && !focusSet.has(i);
        ctx.beginPath();
        ctx.arc(s[0], s[1], r, 0, 6.2832);
        ctx.fillStyle = d
          ? (dim ? "rgba(217,72,15,.25)" : C_DOM)
          : (dim ? "rgba(195,202,213,.30)" : C_MUTE);
        ctx.fill();
        if (S.newOnly && isNewEntrant(i)) {
          ctx.beginPath();
          ctx.arc(s[0], s[1], r + 2.8, 0, 6.2832);
          ctx.strokeStyle = dim ? "rgba(28,126,214,.30)" : C_NEW;
          ctx.lineWidth = 1.7;
          ctx.stroke();
        }
        if (i === hover) {
          ctx.beginPath();
          ctx.arc(s[0], s[1], r + 3.4, 0, 6.2832);
          ctx.strokeStyle = "#111"; ctx.lineWidth = 1.3; ctx.stroke();
        }
      }
    }

    // 标签：贪心避让，靠近边界自动翻到另一侧
    ctx.font = "500 10.5px 'Microsoft YaHei','PingFang SC',sans-serif";
    ctx.textBaseline = "middle";
    const cands = [];
    for (let i = 0; i < NI; i++) {
      if (!domAt(S.yi, S.city, i)) continue;
      if (!S.allLabels && !labelSet.has(i) && i !== hover) continue;
      cands.push(i);
    }
    cands.sort((a, b) => rcaOf(S.yi, S.city, b) - rcaOf(S.yi, S.city, a));
    const boxes = [];
    const hit = (b) => boxes.some(o => !(b[2] < o[0] - 1 || b[0] > o[2] + 1 || b[3] < o[1] - 1 || b[1] > o[3] + 1));
    for (let c = 0; c < cands.length; c++) {
      const i = cands[c];
      const s = toScreen(X[i], Y[i]);
      const txt = IND_LABEL[i];
      const wdt = ctx.measureText(txt).width;
      const hh = 11, r = radiusOf(i) + 4.5;
      const opts = [
        [s[0] + r, s[1], "left"], [s[0] - r, s[1], "right"],
        [s[0] + r, s[1] - 8, "left"], [s[0] + r, s[1] + 8, "left"],
        [s[0], s[1] - r - 7, "center"], [s[0], s[1] + r + 7, "center"],
        [s[0] - r, s[1] - 8, "right"], [s[0] - r, s[1] + 8, "right"],
      ];
      let done = false;
      for (let o = 0; o < opts.length; o++) {
        const tx = opts[o][0], ty = opts[o][1], al = opts[o][2];
        const x0 = al === "left" ? tx : al === "right" ? tx - wdt : tx - wdt / 2;
        const box = [x0, ty - hh / 2, x0 + wdt, ty + hh / 2];
        if (box[0] < 2 || box[2] > cw - 2) continue;
        if (hit(box)) continue;
        boxes.push(box);
        ctx.textAlign = al;
        ctx.lineWidth = 3;
        ctx.strokeStyle = "rgba(255,255,255,.94)";
        ctx.strokeText(txt, tx, ty);
        ctx.fillStyle = i === hover ? "#111" : "#414e60";
        ctx.fillText(txt, tx, ty);
        done = true;
        break;
      }
      if (!done && i === hover) {
        ctx.textAlign = s[0] > cw / 2 ? "right" : "left";
        const tx = s[0] > cw / 2 ? s[0] - r : s[0] + r;
        ctx.lineWidth = 3;
        ctx.strokeStyle = "rgba(255,255,255,.94)";
        ctx.strokeText(txt, tx, s[1]);
        ctx.fillStyle = "#111";
        ctx.fillText(txt, tx, s[1]);
      }
    }
    ctx.textAlign = "left";

    if (hover >= 0) showNodeTip(hover); else netTip.classList.remove("show");
  }

  function showNodeTip(i) {
    const s = toScreen(X[i], Y[i]);
    const d = domAt(S.yi, S.city, i), v = rcaOf(S.yi, S.city, i);
    let html = "<b>" + IND_LABEL[i] + "</b> <span class='k'>" + D.industries[i][0] + "</span><br>";
    html += "<span class='k'>RCA</span> " + (v ? v.toFixed(2) : "&lt;0.01") +
      " <span class='k'>· " + (d ? "主导产业" : "非主导") + "</span>";
    html += "<br><span class='k'>φ≥" + S.phiT.toFixed(2) + " 的关联产业：</span>" + (adj[i] ? adj[i].length : 0) + " 个";
    const cxv = prodCx(S.yi, i);
    html += "<br><span class='k'>技术复杂度 f<sub>zp</sub></span> " + (cxv * 1000).toFixed(2) + " <span class='k'>×10⁻³</span>";
    if (S.newOnly && isNewEntrant(i)) html += "<br><span style='color:#8fc3f0'>t→t+4 新进入产业</span>";
    netTip.innerHTML = html;
    netTip.style.left = Math.max(70, Math.min(cw - 70, s[0])) + "px";
    netTip.style.top = s[1] + "px";
    netTip.classList.add("show");
  }

  /* -------------------------------------------------------- 网络交互 */
  let nNode = -1, nPanning = false, nLast = null, nMoved = false;
  const nbrCache = { id: -1, set: null };
  function neighbourSet(i) {
    if (nbrCache.id === i) return nbrCache.set;
    const s = new Set([i]);
    (adj[i] || []).forEach(j => s.add(j));
    nbrCache.id = i; nbrCache.set = s;
    return s;
  }
  function pick(sx, sy) {
    let best = -1, bd = 1e9;
    for (let i = 0; i < NI; i++) {
      const s = toScreen(X[i], Y[i]);
      const dx = s[0] - sx, dy = s[1] - sy;
      const d = dx * dx + dy * dy;
      const rr = radiusOf(i) + 6;
      if (d < rr * rr && d < bd) { bd = d; best = i; }
    }
    return best;
  }

  canvas.addEventListener("mousedown", function (e) {
    if (S.city < 0) return;
    const r = canvas.getBoundingClientRect();
    const sx = e.clientX - r.left, sy = e.clientY - r.top;
    nLast = [sx, sy]; nMoved = false;
    const hit = pick(sx, sy);
    if (e.button === 0 && hit >= 0) { nNode = hit; canvas.classList.add("grabbing"); }
    else { nPanning = true; canvas.classList.add("grabbing"); }
  });
  window.addEventListener("mouseup", function () {
    if (nNode >= 0 || nPanning) {
      nNode = -1; nPanning = false;
      canvas.classList.remove("grabbing");
    }
  });
  canvas.addEventListener("mousemove", function (e) {
    if (S.city < 0) return;
    const r = canvas.getBoundingClientRect();
    const sx = e.clientX - r.left, sy = e.clientY - r.top;
    if (nNode >= 0) {
      const w = fromScreen(sx, sy);
      X[nNode] = Math.max(6, Math.min(W - 6, w[0]));
      Y[nNode] = Math.max(6, Math.min(H - 6, w[1]));
      draw(); return;
    }
    if (nPanning && nLast) {
      if (Math.abs(sx - nLast[0]) + Math.abs(sy - nLast[1]) > 1.5) nMoved = true;
      nview.x += sx - nLast[0]; nview.y += sy - nLast[1];
      nLast = [sx, sy]; draw(); return;
    }
    const hit = pick(sx, sy);
    if (hit !== hover) {
      hover = hit;
      canvas.classList.toggle("pointing", hit >= 0);
      focusSet = hit >= 0 ? neighbourSet(hit) : null;
      draw();
    } else if (hit >= 0) showNodeTip(hit);
    nLast = null;
  });
  canvas.addEventListener("mouseleave", function () {
    hover = -1; focusSet = null; netTip.classList.remove("show"); draw();
  });
  canvas.addEventListener("wheel", function (e) {
    if (S.city < 0) return;
    e.preventDefault();
    const r = canvas.getBoundingClientRect();
    const sx = e.clientX - r.left, sy = e.clientY - r.top;
    const w = fromScreen(sx, sy);
    nview.k = Math.max(0.3, Math.min(8, nview.k * Math.exp(-e.deltaY * 0.0015)));
    nview.x = sx - w[0] * nview.k;
    nview.y = sy - w[1] * nview.k;
    draw();
  }, { passive: false });

  /* ---------------------------------------------------------- 城市卡 */
  let cardOpen = false;
  function renderCard() {
    if (S.city < 0) { cardEl.classList.add("hidden"); return; }
    const c = D.cities[S.city];
    const n = D.domCnt[S.yi][S.city];
    const nn = newEntrantCount();
    const degSum = adj.reduce((a, b) => a + b.length, 0);

    let html = '<div class="ctop"><div class="cname">' + c[1] +
      ' <small>' + c[2] + " · " + c[3] + "</small></div>" +
      '<button class="close" title="关闭">×</button></div>';
    if (!c[4]) html += '<div class="cnote">该市已撤并，地图上无独立边界</div>';
    if (!n) html += '<div class="cnote">该年该城市没有 RCA ≥ 1 的产业，' +
      "网络中只有背景产业；此类城市多为数据缺失，建议单独核查。</div>";
    html += '<div class="stats">';
    html += "<span><b>" + n + "</b><i>主导产业</i></span>";
    html += "<span><b>" + (100 * n / NI).toFixed(0) + "%</b><i>占全部产业</i></span>";
    html += "<span><b>" + fmtCx(cityCx(S.yi, S.city)) + "</b><i>经济复杂度 ×10³</i></span>";
    if (nn !== null) html += "<span><b>" + nn + "</b><i>t→t+4 新进入</i></span>";
    html += "<span><b>" + EI.length.toLocaleString() + "</b><i>连线</i></span>";
    html += "<span><b>" + (degSum / NI).toFixed(1) + "</b><i>平均度</i></span>";
    html += "</div>";

    const arr = [];
    for (let i = 0; i < NI; i++) if (domAt(S.yi, S.city, i)) arr.push([i, rcaOf(S.yi, S.city, i)]);
    arr.sort((a, b) => b[1] - a[1]);
    if (arr.length) {
      html += '<button class="toggle">' + (cardOpen ? "收起" : "展开") + " RCA 排行</button>";
      if (cardOpen) {
        html += '<div class="list"><table>';
        arr.slice(0, 20).forEach(function (r) {
          html += "<tr><td>" + IND_LABEL[r[0]] + ' <span class="code">' + D.industries[r[0]][0] +
            "</span></td><td class='c'>" + (r[1] > 999 ? ">999" : r[1].toFixed(2)) + "</td></tr>";
        });
        html += "</table></div>";
      }
    }
    cardEl.innerHTML = html;
    cardEl.classList.remove("hidden");
    cardEl.querySelector(".close").onclick = function () { cardEl.classList.add("hidden"); };
    const tg = cardEl.querySelector(".toggle");
    if (tg) tg.onclick = function () { cardOpen = !cardOpen; renderCard(); };
  }

  function renderWarn() {
    const n = EI.length, dens = 100 * n / NPAIRS;
    if (n === 0) {
      warnEl.innerHTML = "当前 φ 门槛过高，没有任何产业对达到门槛。";
      warnEl.classList.remove("hidden");
    } else if (dens > 25) {
      warnEl.innerHTML = "当前门槛 φ ≥ " + S.phiT.toFixed(2) + " 保留了 <b>" + n.toLocaleString() +
        "</b> 条连线（占全部产业对的 " + dens.toFixed(1) + "%），网络已接近全连通，连线结构难以辨识。建议提高到 0.30 以上。";
      warnEl.classList.remove("hidden");
    } else {
      warnEl.classList.add("hidden");
    }
  }

  function updateNetStats() {
    netStatsEl.textContent = "连线 " + EI.length.toLocaleString() + " 条 · 结构基准 " +
      yearOf(edgeYearIdx) + " 年 · 布局按 1/φ 距离 MDS" +
      (S.cxProd ? " · 点面积 ∝ " + yearOf(S.yi) + " 年产业技术复杂度" : "");
  }

  /* ------------------------------------------------------------ 选中 */
  function selectCity(ci) {
    S.city = ci;
    Object.keys(pathByCity).forEach(k => pathByCity[k].classList.toggle("sel", +k === ci));
    netEmpty.style.display = "none";
    document.getElementById("netTitle").textContent = D.cities[ci][1] + " · 产业关联网络";

    rebuildEdges();
    const raw = getLayout(edgeYearIdx);
    normalizeLayout(raw);
    recomputeLabels();
    renderCard();
    renderWarn();
    updateNetStats();
    fitView();
    draw();
    const btn = document.querySelector('.rank button[data-c="' + ci + '"]');
    if (btn) btn.blur();
  }

  const newChk = document.getElementById("newOnly");
  function syncNewChk() {
    const avail = S.yi + 4 < NY;
    newChk.disabled = !avail;
    newChk.parentElement.classList.toggle("off", !avail);
    newChk.parentElement.title = avail
      ? "标出 t 年 RCA<1 而 " + yearOf(S.yi + 4) + " 年 RCA≥1 的产业（T = 4）"
      : "T = 4 的新产业识别需要 t+4 年的数据，数据止于 2012 年，故 " +
        D.years[NY - 4] + " 年以后无法计算";
  }

  function setYear(yi) {
    S.yi = yi;
    document.getElementById("year").value = yearOf(yi);
    document.getElementById("yearVal").textContent = yearOf(yi);
    paintMap();
    syncNewChk();
    if (S.city >= 0) {
      if (S.yearPhi) {
        rebuildEdges();
        normalizeLayout(getLayout(edgeYearIdx));
      }
      recomputeLabels();
      renderCard();
      renderWarn();
      updateNetStats();
      draw();
    }
    listRanks();
  }

  /* ---------------------------------------------------------- 排行榜 */
  function listRanks() {
    const el = document.getElementById("emptyList");
    if (S.city >= 0) { el.innerHTML = ""; return; }
    const arr = D.cities.map((c, i) => [i, D.domCnt[S.yi][i]]).sort((a, b) => b[1] - a[1]);
    el.innerHTML = '<span class="rankHead">' + yearOf(S.yi) + " 年主导产业最多的城市</span>" +
      arr.slice(0, 12).map(r => '<button data-c="' + r[0] + '">' +
        D.cities[r[0]][1].replace(/[市州盟地区]+$/, "") + " <b>" + r[1] + "</b></button>").join("");
    el.querySelectorAll("button").forEach(function (b) {
      b.onclick = () => selectCity(+b.dataset.c);
    });
  }

  /* ------------------------------------------------------------ 控件 */
  const yearEl = document.getElementById("year");
  yearEl.addEventListener("input", () => setYear(+yearEl.value - D.years[0]));

  const phiEl = document.getElementById("phi");
  const phiVal = document.getElementById("phiVal");
  let phiTimer = 0;
  phiEl.addEventListener("input", function () {
    S.phiT = +phiEl.value / 100;
    phiVal.textContent = S.phiT.toFixed(2);
    if (S.city < 0) return;
    clearTimeout(phiTimer);
    phiTimer = setTimeout(function () {
      rebuildEdges(); recomputeLabels(); renderCard(); renderWarn(); updateNetStats();
      if (S.yearPhi) normalizeLayout(getLayout(edgeYearIdx));
      draw();
    }, 60);
  });

  document.getElementById("yearPhi").addEventListener("change", function (e) {
    S.yearPhi = e.target.checked;
    if (S.city < 0) return;
    S.city = S.city; // 布局随 φ 年份变化
    rebuildEdges();
    normalizeLayout(getLayout(edgeYearIdx));
    renderWarn(); updateNetStats(); draw();
  });
  document.getElementById("newOnly").addEventListener("change", function (e) {
    S.newOnly = e.target.checked; draw();
  });
  document.getElementById("labels").addEventListener("change", function (e) {
    S.allLabels = e.target.checked; draw();
  });
  document.getElementById("cxMap").addEventListener("change", function (e) {
    S.cxMap = e.target.checked;
    paintMap();
  });
  document.getElementById("cxProd").addEventListener("change", function (e) {
    S.cxProd = e.target.checked;
    updateNetStats();
    draw();
  });

  const playBtn = document.getElementById("playBtn");
  let playTimer = 0;
  playBtn.onclick = function () {
    if (playTimer) {
      clearInterval(playTimer); playTimer = 0;
      playBtn.textContent = "▶ 播放"; playBtn.classList.remove("on");
      return;
    }
    playBtn.textContent = "⏸ 暂停"; playBtn.classList.add("on");
    playTimer = setInterval(function () { setYear((S.yi + 1) % NY); }, 1100);
  };

  /* ------------------------------------------------------------ 搜索 */
  const datalist = document.getElementById("cityList");
  datalist.innerHTML = D.cities.map(c => "<option>" + c[1] + "</option>").join("");
  const searchEl = document.getElementById("citySearch");
  searchEl.addEventListener("change", function () {
    const q = searchEl.value.trim();
    if (!q) return;
    let idx = D.cities.findIndex(c => c[1] === q);
    if (idx < 0) idx = D.cities.findIndex(c => c[1].indexOf(q) >= 0);
    if (idx >= 0) { selectCity(idx); searchEl.value = ""; searchEl.blur(); }
  });

  /* -------------------------------------------------------------- 帮助 */
  const helpEl = document.getElementById("help");
  document.getElementById("helpBtn").onclick = () => helpEl.classList.remove("hidden");
  document.getElementById("helpClose").onclick = () => helpEl.classList.add("hidden");
  helpEl.addEventListener("click", e => { if (e.target === helpEl) helpEl.classList.add("hidden"); });
  window.addEventListener("keydown", function (e) {
    if (e.key === "Escape") helpEl.classList.add("hidden");
    if (e.target.tagName === "INPUT") return;
    if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
      const yi = Math.max(0, Math.min(NY - 1, S.yi + (e.key === "ArrowRight" ? 1 : -1)));
      if (yi !== S.yi) setYear(yi);
    }
  });

  /* ------------------------------------------------------------ 启动 */
  window.addEventListener("resize", resizeCanvas);

  const QS = new URLSearchParams(location.search);
  if (QS.has("phi")) {
    const v = parseFloat(QS.get("phi"));
    if (isFinite(v)) {
      S.phiT = Math.max(0.05, Math.min(0.60, v));
      phiEl.value = Math.round(S.phiT * 100);
      phiVal.textContent = S.phiT.toFixed(2);
    }
  }
  if (QS.get("yphi") === "1") { S.yearPhi = true; document.getElementById("yearPhi").checked = true; }
  if (QS.get("new") === "1") { S.newOnly = true; document.getElementById("newOnly").checked = true; }
  if (QS.get("labels") === "1") { S.allLabels = true; document.getElementById("labels").checked = true; }
  if (QS.get("cxm") === "1") { S.cxMap = true; document.getElementById("cxMap").checked = true; }
  if (QS.get("cxp") === "1") { S.cxProd = true; document.getElementById("cxProd").checked = true; }

  resizeCanvas();
  let yi0 = NY - 1;
  if (QS.has("y")) { const k = D.years.indexOf(+QS.get("y")); if (k >= 0) yi0 = k; }
  setYear(yi0);
  if (QS.has("c")) {
    const code = +QS.get("c");
    const ci = D.cities.findIndex(c => c[0] === code);
    if (ci >= 0) selectCity(ci);
  }
  document.getElementById("mapNote").textContent =
    "边界为现行地级行政区划（DataV.GeoAtlas）。巢湖市、莱芜市已分别于 2011、2019 年撤销，地图上无独立边界，可用上方搜索框进入。";

  // 空闲时预热默认年份的布局，避免首次点击城市时等待
  setTimeout(function () {
    try { getLayout(STRUCT_YI); } catch (e) { /* 忽略 */ }
  }, 60);
})();
