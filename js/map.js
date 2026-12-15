// Clean, label-free "web map" renderer (Google-Maps-like terrain look).
// All geometry is in a 0..1000 data space per view.

const WATER = '#aadaff';
const WATER_EDGE = '#8fc6ef';
const LAND = '#f5f3ee';
const PIN = '#ea4335';
const PIN_DARK = '#b31412';

export function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Decode the embedded terrain images once, before drawing. */
export async function prepareMap(data) {
  await Promise.all(Object.values(data).map(async (v) => {
    if (v.relief && !v._img) {
      const img = new Image();
      img.src = v.relief;
      try { await img.decode(); v._img = img; } catch { /* draw without terrain */ }
    }
  }));
  return data;
}

function addSmooth(path, flat, start, closed) {
  const n = (flat.length - start) / 2;
  if (n < 2) return;
  const X = (i) => flat[start + 2 * i], Y = (i) => flat[start + 2 * i + 1];
  if (closed) {
    path.moveTo(X(0), Y(0));
    for (let i = 1; i < n; i++) path.lineTo(X(i), Y(i));
    path.closePath();
  } else {
    path.moveTo(X(0), Y(0));
    for (let i = 1; i < n - 1; i++) path.quadraticCurveTo(X(i), Y(i), (X(i) + X(i + 1)) / 2, (Y(i) + Y(i + 1)) / 2);
    path.lineTo(X(n - 1), Y(n - 1));
  }
}

function polyPath(polys) {
  const p = new Path2D();
  for (const rings of polys) for (const ring of rings) addSmooth(p, ring, 0, true);
  return p;
}

function drawPin(ctx, x, y, s) {
  // classic map pin, tip at (x, y)
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(s / 40, s / 40);
  ctx.beginPath();
  ctx.ellipse(0, 1, 7, 2.5, 0, 0, Math.PI * 2);
  ctx.fillStyle = 'rgba(0,0,0,0.25)';
  ctx.fill();
  const p = new Path2D();
  p.moveTo(0, 0);
  p.bezierCurveTo(-3, -9, -13, -17, -13, -27);
  p.arc(0, -27, 13, Math.PI, 0);
  p.bezierCurveTo(13, -17, 3, -9, 0, 0);
  p.closePath();
  ctx.fillStyle = PIN;
  ctx.fill(p);
  ctx.lineWidth = 1.6;
  ctx.strokeStyle = PIN_DARK;
  ctx.stroke(p);
  ctx.beginPath();
  ctx.arc(0, -27, 4.6, 0, Math.PI * 2);
  ctx.fillStyle = PIN_DARK;
  ctx.fill();
  ctx.restore();
}

function drawScale(ctx, kmAcross) {
  const step = kmAcross <= 100 ? 10 : 50;
  const w = (step / kmAcross) * 1000;
  const x1 = 975, x0 = x1 - w, y = 972;
  ctx.save();
  ctx.font = '600 20px Roboto, "Helvetica Neue", Arial, sans-serif';
  ctx.textAlign = 'right';
  ctx.textBaseline = 'bottom';
  const label = `${step} km`;
  const tw = ctx.measureText(label).width;
  ctx.fillStyle = 'rgba(255,255,255,0.8)';
  ctx.fillRect(x0 - tw - 22, y - 26, w + tw + 30, 34);
  ctx.fillStyle = '#5f6368';
  ctx.fillText(label, x0 - 10, y + 2);
  ctx.strokeStyle = '#5f6368';
  ctx.lineWidth = 2.5;
  ctx.beginPath();
  ctx.moveTo(x0, y - 12); ctx.lineTo(x0, y); ctx.lineTo(x1, y); ctx.lineTo(x1, y - 12);
  ctx.stroke();
  ctx.restore();
}

/**
 * Draw one view of a city map.
 * opts: { seed, view: 'near'|'wide', label?: string, showNearBox?: boolean }
 */
export function drawMap(canvas, data, opts) {
  const v = data[opts.view];
  const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
  const css = canvas.clientWidth || 600;
  const S = Math.round(css * dpr);
  if (canvas.width !== S) { canvas.width = S; canvas.height = S; }
  const ctx = canvas.getContext('2d');
  const k = S / 1000;
  const wide = opts.view === 'wide';

  ctx.setTransform(k, 0, 0, k, 0, 0);
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';

  // sea everywhere, then land on top
  ctx.fillStyle = WATER;
  ctx.fillRect(0, 0, 1000, 1000);
  const landPath = polyPath(v.land);
  ctx.save();
  ctx.clip(landPath, 'evenodd');
  ctx.fillStyle = LAND;
  ctx.fillRect(0, 0, 1000, 1000);
  if (v._img) {
    const cell = 1000 / (v._img.width - 1);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(v._img, -cell / 2, -cell / 2, 1000 + cell, 1000 + cell);
  }
  ctx.restore();

  // rivers
  const RW = [0, 0.9, 1.3, 1.9, 2.7, 3.8, 5.2, 7];
  for (const rv of v.rivers) {
    const cls = rv[0];
    if (cls < 2 && wide) continue;
    const p = new Path2D();
    addSmooth(p, rv, 1, false);
    ctx.lineWidth = RW[cls] * (wide ? 0.8 : 1);
    ctx.strokeStyle = WATER;
    ctx.stroke(p);
  }

  // lakes, lagoons and wide rivers
  if (v.lakes.length) {
    const lakePath = polyPath(v.lakes);
    ctx.fillStyle = WATER;
    ctx.fill(lakePath, 'evenodd');
    ctx.lineWidth = 0.8;
    ctx.strokeStyle = WATER_EDGE;
    ctx.stroke(lakePath);
  }
  // faint shoreline
  if (v.landFrac < 0.995) {
    ctx.lineWidth = 1;
    ctx.strokeStyle = WATER_EDGE;
    ctx.stroke(landPath);
  }

  if (wide && opts.showNearBox) {
    const f = (data.near.km / data.wide.km) * 1000;
    ctx.setLineDash([12, 8]);
    ctx.strokeStyle = 'rgba(26,115,232,0.9)';
    ctx.lineWidth = 2.5;
    ctx.strokeRect(500 - f / 2, 500 - f / 2, f, f);
    ctx.setLineDash([]);
  }

  drawPin(ctx, 500, 500, wide ? 46 : 54);

  if (opts.label) {
    ctx.font = `600 ${opts.label.length > 14 ? 34 : 42}px Roboto, "Helvetica Neue", Arial, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    ctx.lineWidth = 8;
    ctx.strokeStyle = 'rgba(255,255,255,0.95)';
    ctx.strokeText(opts.label, 500, 512);
    ctx.fillStyle = '#202124';
    ctx.fillText(opts.label, 500, 512);
  }

  drawScale(ctx, v.km);
  ctx.setTransform(1, 0, 0, 1, 0, 0);
}

/** Small world map with a "somewhere in here" circle. */
export function drawWorld(canvas, rings, circle) {
  const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
  const W = Math.round((canvas.clientWidth || 300) * dpr);
  const H = Math.round(W / 2.2);
  canvas.width = W; canvas.height = H;
  const ctx = canvas.getContext('2d');
  const lat0 = 80, lat1 = -60;
  const X = (lon) => ((lon + 180) / 360) * W;
  const Y = (lat) => ((lat0 - lat) / (lat0 - lat1)) * H;
  ctx.fillStyle = WATER;
  ctx.fillRect(0, 0, W, H);
  const p = new Path2D();
  for (const ring of rings) {
    p.moveTo(X(ring[0]), Y(ring[1]));
    for (let i = 2; i < ring.length; i += 2) p.lineTo(X(ring[i]), Y(ring[i + 1]));
    p.closePath();
  }
  ctx.fillStyle = '#e8eedf';
  ctx.fill(p);
  ctx.strokeStyle = WATER_EDGE;
  ctx.lineWidth = Math.max(1, dpr * 0.6);
  ctx.stroke(p);
  if (circle) {
    const rx = (circle.r / (111.32 * Math.cos((circle.lat * Math.PI) / 180)) / 360) * W;
    const ry = (circle.r / 110.57 / (lat0 - lat1)) * H;
    ctx.beginPath();
    ctx.ellipse(X(circle.lon), Y(circle.lat), Math.max(rx, 4 * dpr), Math.max(ry, 4 * dpr), 0, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(234,67,53,0.2)';
    ctx.fill();
    ctx.strokeStyle = PIN;
    ctx.lineWidth = 2 * dpr;
    ctx.stroke();
  }
}
