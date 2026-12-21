const Lift3D = (() => {
  const L = {};
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const isNum = v => v !== null && v !== undefined && v !== '' && typeof v !== 'boolean' && !(v instanceof Date) && isFinite(+v);

  function validateData(data) {
    if (!Array.isArray(data)) throw new TypeError('Lift3D data must be an array of objects');
    if (data.length === 0) return;
    const invalid = data.findIndex(row => row === null || typeof row !== 'object' || Array.isArray(row));
    if (invalid !== -1) throw new TypeError(`Lift3D data row ${invalid} must be an object`);
  }

  function validateColumn(cols, name, label = 'Column') {
    if (name && !cols.some(column => column.name === name)) {
      throw new Error(`${label} '${name}' does not exist in the data`);
    }
  }

  function columns(data) {
    validateData(data);
    if (data.length === 0) return [];
    return Object.keys(data[0] || {}).map(name => {
      const vals = data.map(r => r[name]);
      const type = vals.every(v => v instanceof Date) ? 'date' : vals.every(isNum) ? 'number' : 'category';
      return { name, type, unique: new Set(vals.map(String)).size };
    });
  }
  L.columns = columns;

  function axisFor(data, name, info) {
    const cat = info.type === 'category';
    const vals = data.map(r => info.type === 'number' ? +r[name] : r[name]);
    let sc, ticks, fmt;
    if (cat) {
      const dom = [...new Set(vals.map(String))];
      sc = d3.scalePoint(dom, [-1, 1]).padding(.5);
      const step = Math.ceil(dom.length / 8);
      ticks = dom.filter((_, i) => i % step === 0); fmt = s => s;
    } else {
      sc = (info.type === 'date' ? d3.scaleTime() : d3.scaleLinear()).domain(d3.extent(vals)).range([-1, 1]).nice();
      ticks = sc.ticks(5); fmt = sc.tickFormat(5);
    }
    return {
      label: name,
      scale: v => sc(cat ? String(v) : info.type === 'number' ? +v : v),
      ticks: ticks.map(t => ({ pos: sc(t), text: fmt(t) }))
    };
  }

  function pca(Z, k = 3) {
    const n = Z.length, p = Z[0].length;
    const C = d3.range(p).map(i => d3.range(p).map(j => d3.sum(Z, r => r[i] * r[j]) / Math.max(1, n - 1)));
    const comps = [], total = d3.sum(C.map((r, i) => r[i])) || 1;
    for (let c = 0; c < Math.min(k, p); c++) {
      let v = d3.range(p).map((_, i) => Math.sin(i + 1 + 2 * c));
      for (let it = 0; it < 300; it++) {
        const w = C.map(row => d3.sum(row, (x, i) => x * v[i]));
        const nr = Math.hypot(...w) || 1; v = w.map(x => x / nr);
      }
      const lam = d3.sum(C.map((row, i) => d3.sum(row, (x, j) => x * v[j]) * v[i]));
      comps.push({ v, lam });
      for (let i = 0; i < p; i++) for (let j = 0; j < p; j++) C[i][j] -= lam * v[i] * v[j];
    }
    while (comps.length < k) comps.push({ v: new Array(p).fill(0), lam: 0 });
    return { scores: Z.map(r => comps.map(c => d3.sum(c.v, (x, i) => x * r[i]))), explained: comps.map(c => c.lam / total) };
  }

  L.lift = function (data, o = {}) {
    validateData(data);
    const options = normalizeOptions(o);
    const cols = columns(data);
    if (cols.length === 0) {
      return { points: [], axes: [], meta: { mode: options.mode }, columns: [] };
    }

    const info = Object.fromEntries(cols.map(c => [c.name, c]));
    const nums = cols.filter(c => c.type === 'number').map(c => c.name);
    const mode = options.mode;
    let points, axes, meta = { mode };

    if (mode !== 'axes' && mode !== 'pca' && mode !== 'grid') {
      throw new Error(`Unknown lift mode '${mode}'`);
    }

    if (mode === 'axes') {
      if (nums.length === 0) throw new Error('Axes mode requires at least one numeric column');
      validateColumn(cols, options.x, 'X column');
      validateColumn(cols, options.y, 'Y column');
      validateColumn(cols, options.z, 'Z column');
      const n = [options.x || nums[0], options.y || nums[1] || nums[0], options.z || nums[2] || nums[0]];
      n.forEach(name => {
        if (info[name]?.type !== 'number') throw new Error(`Axes column '${name}' must be numeric`);
      });
      axes = n.map(c => axisFor(data, c, info[c]));
      points = data.map((row, i) => ({ i, row, pos: axes.map((a, k) => a.scale(row[n[k]])) }))
        .filter(point => point.pos.every(Number.isFinite));
    } else if (mode === 'pca') {
      if (nums.length === 0) throw new Error('PCA mode requires at least one numeric column');
      const M = data.map(r => nums.map(c => isNum(r[c]) ? +r[c] : NaN));
      if (M.some(row => row.some(value => !Number.isFinite(value)))) {
        throw new Error('PCA mode requires numeric values with no missing or invalid entries');
      }
      const mu = nums.map((_, j) => d3.mean(M, r => r[j])), sd = nums.map((_, j) => d3.deviation(M, r => r[j]) || 1);
      const { scores, explained } = pca(M.map(r => r.map((v, j) => (v - mu[j]) / sd[j])));
      meta.explained = explained;
      axes = [0, 1, 2].map(k => {
        const sc = d3.scaleLinear().domain(d3.extent(scores, s => s[k])).range([-1, 1]).nice();
        return { label: `PC${k + 1} (${Math.round(explained[k] * 100)}%)`, sc, ticks: sc.ticks(5).map(t => ({ pos: sc(t), text: sc.tickFormat(5)(t) })) };
      });
      points = data.map((row, i) => ({ i, row, pos: axes.map((a, k) => a.sc(scores[i][k])) }));
    } else {
      if (nums.length === 0) throw new Error('Grid mode requires at least one numeric column');
      const rowCol = cols.find(c => c.type !== 'number')?.name;
      const vc = options.columns || nums;
      vc.forEach(name => {
        validateColumn(cols, name, 'Grid column');
        if (info[name]?.type !== 'number') throw new Error(`Grid column '${name}' must be numeric`);
      });
      if (data.some(row => vc.some(name => !isNum(row[name])))) {
        throw new Error('Grid mode requires numeric values with no missing or invalid entries');
      }
      const n = data.length;
      const all = data.flatMap(r => vc.map(c => +r[c]));
      const mk = v => d3.scaleLinear().domain([Math.min(0, d3.min(v)), d3.max(v)]).range([-1, 1]);
      const gs = mk(all).nice(), per = vc.map(c => mk(data.map(r => +r[c])));
      const xs = d3.scalePoint(vc, [-1, 1]).padding(.3), ys = d3.scalePoint(d3.range(n), [-1, 1]).padding(.3);
      const step = Math.ceil(n / 12);
      points = []; meta.grid = data.map(() => []);
      data.forEach((row, i) => vc.forEach((c, j) => {
        const value = +row[c];
        const p = { i, j, row, value, col: c, pos: [xs(c), ys(i), (options.normalize === 'column' ? per[j] : gs)(value)] };
        points.push(p); meta.grid[i][j] = p;
      }));
      axes = [
        { label: 'columns', ticks: vc.map(c => ({ pos: xs(c), text: c })) },
        { label: rowCol || 'row', ticks: d3.range(n).filter(i => i % step === 0).map(i => ({ pos: ys(i), text: rowCol ? String(data[i][rowCol]) : String(i + 1) })) },
        { label: 'value', ticks: options.normalize === 'column' ? [] : gs.ticks(5).map(t => ({ pos: gs(t), text: gs.tickFormat(5)(t) })) }
      ];
    }
    return { points, axes, meta, columns: cols };
  };

  L.project = function (p, cam) {
    if (!Array.isArray(p) || p.length !== 3 || p.some(v => !Number.isFinite(v))) {
      throw new TypeError('Lift3D project point must contain three finite coordinates');
    }
    if (!cam || typeof cam !== 'object') throw new TypeError('Lift3D camera must be an object');
    if (!Number.isFinite(cam.scale) || cam.scale <= 0) throw new TypeError('Lift3D camera scale must be positive');

    const [x, y, z] = p, ca = Math.cos(cam.yaw), sa = Math.sin(cam.yaw), cb = Math.cos(cam.pitch), sb = Math.sin(cam.pitch);
    const x1 = x * ca - y * sa, y1 = x * sa + y * ca;
    const depth = y1 * cb - z * sb, up = y1 * sb + z * cb;
    const D = cam.distance || 4.5, f = cam.projection === 'orthographic' ? 1 : D / (D + depth);
    return { sx: (cam.cx || 0) + x1 * f * cam.scale, sy: (cam.cy || 0) - up * f * cam.scale, depth, f };
  };

  L.create = function (svgEl, data, opts) {
    if (!svgEl || typeof svgEl !== 'object') throw new TypeError('Lift3D requires an SVG element');
    validateData(data);
    const W = 800, H = 560, svg = d3.select(svgEl).attr('viewBox', `0 0 ${W} ${H}`);
    const st = Object.assign({ mode: 'axes', yaw: -0.7, pitch: 0.55, zoom: 1, projection: 'perspective', drop: true, spin: false }, opts);
    let lift, cols;
    const fmt = d3.format('~s');
    const cubeLayer = svg.append('g').attr('class', 'cube');
    const dropLayer = svg.append('g').attr('class', 'drop-lines');
    const gridLayer = svg.append('g').attr('class', 'grid');
    const pointLayer = svg.append('g').attr('class', 'points');
    const labelLayer = svg.append('g').attr('class', 'labels');
    const legendLayer = svg.append('g').attr('class', 'legend');
    const emptyLayer = svg.append('g').attr('class', 'empty-state');

    function colorer() {
      const seq = dom => d3.scaleSequential(d3.interpolateViridis).domain(dom);
      if (st.mode === 'grid') { const sc = seq(d3.extent(lift.points, p => p.value)); return { f: p => sc(p.value), val: v => sc(v), label: 'value' }; }
      const info = cols.find(c => c.name === st.color);
      if (info && info.type === 'category') {
        const dom = [...new Set(data.map(r => String(r[st.color])))];
        const sc = d3.scaleOrdinal(d3.schemeTableau10).domain(dom);
        return { f: p => sc(String(p.row[st.color])), cat: dom.slice(0, 10).map(d => [d, sc(d)]), label: st.color };
      }
      if (info && info.type === 'number') {
        const e = d3.extent(data, r => +r[st.color]), sc = seq(e);
        return { f: p => sc(+p.row[st.color]), label: `${st.color}: ${fmt(e[0])} → ${fmt(e[1])}` };
      }
      const sc = seq([-1, 1]); return { f: p => sc(p.pos[2]), label: 'color = height' };
    }

    function buildSceneData() {
      if (!lift || !lift.points || lift.points.length === 0) {
        emptyLayer.selectAll('text').data(['No data to display']).join('text')
          .attr('class', 'm')
          .attr('x', W / 2)
          .attr('y', H / 2)
          .attr('text-anchor', 'middle')
          .text(d => d);
        return { col: { f: () => 'transparent', val: () => 'transparent', cat: null, label: '' }, cubeEdges: [], labels: [], grid: [], points: [], drops: [], legendItems: [], legendLabel: '', pcaLabel: null };
      }
      emptyLayer.selectAll('text').remove();

      const cam = { yaw: st.yaw, pitch: st.pitch, projection: st.projection, cx: W / 2, cy: H / 2 + 12, scale: 190 * st.zoom };
      const P = p => L.project(p, cam);
      const col = colorer();
      const sizeScale = st.size && cols.find(c => c.name === st.size && c.type === 'number') && st.mode !== 'grid'
        ? d3.scaleLinear().domain(d3.extent(data, r => +r[st.size])).range([2.5, 9])
        : null;

      const corners = d3.range(8).map(i => [i & 1 ? 1 : -1, i & 2 ? 1 : -1, i & 4 ? 1 : -1]);
      const cubeEdges = [];
      d3.range(8).forEach(i => [1, 2, 4].forEach(b => {
        if (!(i & b)) cubeEdges.push({ from: P(corners[i]), to: P(corners[i | b]) });
      }));

      const nearest = fn => [-1, 1].map(s => [s, P(fn(s)).depth]).sort((a, b) => a[1] - b[1])[0][0];
      const sy = nearest(s => [0, s, -1]);
      const sx = nearest(s => [s, 0, -1]);
      const bottomCorner = [[-1, -1], [-1, 1], [1, -1], [1, 1]]
        .map(c => [c, P([c[0], c[1], 0]).sx])
        .sort((a, b) => a[1] - b[1])[0][0];

      const [ax, ay, az] = lift.axes;
      const labels = [];
      const addLabel = (position, text, cls = 'm', anchor = 'middle') => {
        const projected = P(position);
        labels.push({ x: projected.sx, y: projected.sy, text: String(text), cls, anchor });
      };
      ax.ticks.forEach(t => addLabel([t.pos, sy * 1.14, -1.08], t.text));
      ay.ticks.forEach(t => addLabel([sx * 1.14, t.pos, -1.08], t.text));
      az.ticks.forEach(t => addLabel([bottomCorner[0] * 1.1, bottomCorner[1] * 1.1, t.pos], t.text, 'm', 'end'));
      addLabel([0, sy * 1.45, -1.2], ax.label, 'ax');
      addLabel([sx * 1.5, 0, -1.2], ay.label, 'ax');
      addLabel([bottomCorner[0] * 1.2, bottomCorner[1] * 1.2, 1.12], az.label, 'ax');

      const grid = [];
      if (st.mode === 'grid') {
        const G = lift.meta.grid;
        for (let i = 0; i < G.length - 1; i++) {
          for (let j = 0; j < G[0].length - 1; j++) {
            const rows = [G[i][j], G[i + 1][j], G[i + 1][j + 1], G[i][j + 1]];
            const projected = rows.map(p => P(p.pos));
            grid.push({
              depth: d3.mean(projected, p => p.depth),
              points: projected.map(p => [p.sx.toFixed(1), p.sy.toFixed(1)].join(',')).join(' '),
              value: d3.mean(rows, p => p.value)
            });
          }
        }
        grid.sort((a, b) => b.depth - a.depth);
      }

      const points = lift.points.map(point => {
        const projected = P(point.pos);
        const radius = (st.mode === 'grid' ? 2.2 : sizeScale ? sizeScale(+point.row[st.size]) : 4.5) * projected.f;
        return {
          key: st.mode === 'grid' ? `${point.i}:${point.j}` : String(point.i),
          point,
          projected,
          radius,
          tip: Object.entries(point.row).map(([key, value]) => `${key}: ${value}`).join('\n')
        };
      }).sort((a, b) => b.projected.depth - a.projected.depth);

      const drops = st.drop && st.mode !== 'grid' ? points.map(item => {
        const base = P([item.point.pos[0], item.point.pos[1], -1]);
        return { key: item.key, point: item.point, projected: item.projected, base };
      }) : [];

      return {
        col,
        cubeEdges,
        labels,
        grid,
        points,
        drops,
        legendItems: col.cat || [],
        legendLabel: col.cat ? '' : col.label,
        pcaLabel: st.mode === 'pca'
          ? `top 3 components keep ${Math.round(d3.sum(lift.meta.explained) * 100)}% of variance`
          : null
      };
    }

    function draw() {
      const scene = buildSceneData();

      cubeLayer.selectAll('line').data(scene.cubeEdges).join('line')
        .attr('x1', d => d.from.sx)
        .attr('y1', d => d.from.sy)
        .attr('x2', d => d.to.sx)
        .attr('y2', d => d.to.sy)
        .attr('stroke', 'var(--line)')
        .attr('stroke-width', 1);

      labelLayer.selectAll('text').data(scene.labels).join('text')
        .attr('class', d => d.cls)
        .attr('x', d => d.x)
        .attr('y', d => d.y)
        .attr('text-anchor', d => d.anchor)
        .attr('dominant-baseline', 'middle')
        .text(d => d.text);

      gridLayer.selectAll('polygon').data(scene.grid).join('polygon')
        .attr('points', d => d.points)
        .attr('fill', d => scene.col.val(d.value))
        .attr('fill-opacity', .88)
        .attr('stroke', 'var(--bg)')
        .attr('stroke-width', .6);

      dropLayer.selectAll('line').data(scene.drops, d => d.key).join('line')
        .attr('x1', d => d.projected.sx)
        .attr('y1', d => d.projected.sy)
        .attr('x2', d => d.base.sx)
        .attr('y2', d => d.base.sy)
        .attr('stroke', d => scene.col.f(d.point))
        .attr('stroke-opacity', .3);

      const points = pointLayer.selectAll('circle.point')
        .data(scene.points, d => d.key);
      const entered = points.enter().append('circle').attr('class', 'point');
      entered.append('title');
      entered.merge(points)
        .attr('cx', d => d.projected.sx.toFixed(1))
        .attr('cy', d => d.projected.sy.toFixed(1))
        .attr('r', d => d.radius.toFixed(2))
        .attr('fill', d => scene.col.f(d.point))
        .attr('fill-opacity', .9)
        .attr('stroke', 'var(--bg)')
        .attr('stroke-width', .7);
      entered.merge(points).select('title').text(d => d.tip);
      points.exit().remove();

      const legendItems = scene.legendItems;
      legendLayer.selectAll('g.legend-item').data(legendItems).join(
        enter => {
          const item = enter.append('g').attr('class', 'legend-item');
          item.append('circle').attr('r', 5);
          item.append('text').attr('class', 't').attr('x', 10).attr('dominant-baseline', 'middle');
          return item;
        }
      ).attr('transform', (d, i) => `translate(18,${24 + i * 16})`);
      legendLayer.selectAll('g.legend-item circle').data(legendItems)
        .attr('fill', d => d[1]);
      legendLayer.selectAll('g.legend-item text').data(legendItems)
        .text(d => d[0]);

      legendLayer.selectAll('text.legend-label').data([scene.legendLabel]).join('text')
        .attr('class', 'm legend-label')
        .attr('x', 14)
        .attr('y', scene.legendItems.length ? 24 + scene.legendItems.length * 16 + 6 : 18)
        .text(d => d);

      legendLayer.selectAll('text.pca-label').data(scene.pcaLabel ? [scene.pcaLabel] : []).join('text')
        .attr('class', 'm pca-label')
        .attr('x', W - 14)
        .attr('y', 18)
        .attr('text-anchor', 'end')
        .text(d => d);
    }

    function relift() { cols = L.columns(data); lift = L.lift(data, st); draw(); }

    svg.call(d3.drag().on('drag', e => { st.yaw += e.dx * 0.008; st.pitch = clamp(st.pitch + e.dy * 0.008, -1.5, 1.5); draw(); }));
    svg.on('wheel.zoom', e => { e.preventDefault(); st.zoom = clamp(st.zoom * Math.exp(-e.deltaY * 0.001), 0.4, 3); draw(); }, { passive: false });
    d3.timer(() => { if (st.spin) { st.yaw += 0.006; draw(); } });
    relift();

    return {
      state: st,
      get lift() { return lift; },
      update(o) { const heavy = ['mode', 'x', 'y', 'z', 'normalize', 'columns'].some(k => k in o); Object.assign(st, o); heavy ? relift() : draw(); },
      setData(d, o) { data = d; Object.assign(st, o); relift(); }
    };
  };

  return L;
})();
window.Lift3D = Lift3D;
Lift3D.defaults = Object.freeze({
    mode: 'axes',
    x: null,
    y: null,
    z: null,
    color: null,
    size: null,
    columns: null,
    normalize: null,
    yaw: -0.7,
    pitch: 0.55,
    zoom: 1,
    projection: 'perspective',
    drop: true,
    spin: false
  });
  const HEAVY_UPDATE_KEYS = Object.freeze(['mode', 'x', 'y', 'z', 'normalize', 'columns']);
  const LIFT_MODES = new Set(['axes', 'pca', 'grid']);
  const PROJECTION_MODES = new Set(['perspective', 'orthographic']);

  function normalizeOptions(options = {}) {
    if (options === null || typeof options !== 'object' || Array.isArray(options)) {
      throw new TypeError('Lift3D options must be an object');
    }
    const normalized = Object.assign({}, Lift3D.defaults, options);

    if (!LIFT_MODES.has(normalized.mode)) throw new Error(`Unknown lift mode '${normalized.mode}'`);
    if (!PROJECTION_MODES.has(normalized.projection)) throw new Error(`Unknown projection mode '${normalized.projection}'`);
    if (!Number.isFinite(normalized.zoom) || normalized.zoom <= 0) throw new Error('Lift3D zoom must be positive');
    if (!Number.isFinite(normalized.yaw)) throw new Error('Lift3D yaw must be a finite number');
    if (!Number.isFinite(normalized.pitch)) throw new Error('Lift3D pitch must be a finite number');
    if (typeof normalized.drop !== 'boolean') throw new TypeError('Lift3D drop must be a boolean');
    if (typeof normalized.spin !== 'boolean') throw new TypeError('Lift3D spin must be a boolean');

    return normalized;
  }
