/*
 * Triangle mosaic background + "Random Triangle Grid Wipe" page transition.
 * Loaded (without defer) in the <head> of every page.
 */
(() => {
  const BG = [5, 5, 5];
  const STORAGE_KEY = 'tri-wipe-origin';
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const root = document.documentElement;

  // Hide the page until the reveal overlay is painted, so there is no flash of content.
  let incomingOrigin = null;
  try {
    incomingOrigin = JSON.parse(sessionStorage.getItem(STORAGE_KEY));
    sessionStorage.removeItem(STORAGE_KEY);
  } catch (error) { incomingOrigin = null; }
  if (incomingOrigin && !reducedMotion) {
    const style = document.createElement('style');
    style.textContent = 'html.tri-wipe-in{background:#050505}html.tri-wipe-in body{opacity:0}';
    document.head.appendChild(style);
    root.classList.add('tri-wipe-in');
  }

  const seeded = (seed) => () => {
    seed |= 0; seed = (seed + 0x6D2B79F5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };

  // Build an equilateral triangle grid that covers width x height.
  const buildGrid = (width, height, side) => {
    const h = side * Math.sqrt(3) / 2;
    const triangles = [];
    const rows = Math.ceil(height / h) + 1;
    const cols = Math.ceil(width / (side / 2)) + 2;
    for (let r = 0; r < rows; r += 1) {
      const y = r * h;
      for (let c = -1; c < cols; c += 1) {
        const cx = c * side / 2;
        const up = (c + r) % 2 === 0;
        const points = up
          ? [[cx - side / 2, y + h], [cx + side / 2, y + h], [cx, y]]
          : [[cx - side / 2, y], [cx + side / 2, y], [cx, y + h]];
        triangles.push({ points, x: cx, y: up ? y + h * 2 / 3 : y + h / 3 });
      }
    }
    return triangles;
  };

  const setupCanvas = (canvas) => {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(window.innerWidth * dpr);
    canvas.height = Math.round(window.innerHeight * dpr);
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return ctx;
  };

  const traceTriangle = (ctx, tri, scale, rotation) => {
    const cos = Math.cos(rotation);
    const sin = Math.sin(rotation);
    ctx.beginPath();
    tri.points.forEach(([px, py], index) => {
      const dx = (px - tri.x) * scale;
      const dy = (py - tri.y) * scale;
      const x = tri.x + dx * cos - dy * sin;
      const y = tri.y + dx * sin + dy * cos;
      if (index === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    });
    ctx.closePath();
  };

  /* ---------- Background mosaic ---------- */
  const drawMosaic = (canvas) => {
    const width = window.innerWidth;
    const height = window.innerHeight;
    const ctx = setupCanvas(canvas);
    ctx.clearRect(0, 0, width, height);
    const side = Math.max(54, Math.min(104, width / 15));
    const random = seeded(20260208);
    const strength = width < 620 ? 0.6 : 1;

    buildGrid(width, height, side).forEach((tri) => {
      const roll = random();
      const toneRoll = random();
      // Distance to the top-left and bottom-right corners, normalised to the viewport.
      const dTopLeft = Math.hypot(tri.x / width, tri.y / height * 0.9);
      const dBottomRight = Math.hypot((width - tri.x) / width, (height - tri.y) / height * 0.9);
      const closeness = Math.max(0, 1 - Math.min(dTopLeft, dBottomRight) / 0.47);
      if (closeness <= 0 || roll > Math.pow(closeness, 1.05) * 1.3) return;

      // A few bold triangles near the corners, many soft ones further out.
      let alpha = 0.018 + toneRoll * 0.05 + Math.pow(closeness, 1.6) * 0.11;
      if (toneRoll > 0.86) alpha += 0.06 * closeness;
      ctx.fillStyle = `rgba(255,255,255,${(alpha * strength).toFixed(3)})`;
      traceTriangle(ctx, tri, 0.985, 0);
      ctx.fill();
    });
  };

  const mountMosaic = () => {
    const canvas = document.createElement('canvas');
    canvas.className = 'tri-mosaic';
    canvas.setAttribute('aria-hidden', 'true');
    canvas.style.cssText = 'position:fixed;inset:0;width:100%;height:100%;z-index:-1;pointer-events:none;';
    document.body.prepend(canvas);
    drawMosaic(canvas);
    let resizeFrame = 0;
    let lastWidth = window.innerWidth;
    window.addEventListener('resize', () => {
      // Ignore mobile toolbar height jitter; redraw on real size changes.
      if (Math.abs(window.innerWidth - lastWidth) < 2 && window.innerWidth < 800) return;
      lastWidth = window.innerWidth;
      cancelAnimationFrame(resizeFrame);
      resizeFrame = requestAnimationFrame(() => drawMosaic(canvas));
    });
  };

  /* ---------- Radial triangle grid wipe ----------
   * A circular shockwave expands from the clicked button. Each triangle it
   * passes appears as a thin outline, flickers in at its own transparency
   * (a few flash bright), then settles to solid black.
   */
  const WAVE = 820;    // ms for the ring to reach the farthest corner (eased)
  const JITTER = 45;   // tiny per-triangle offset: keeps the front circular but alive
  const GROW = 420;    // ms of the outline -> translucent phase for one triangle
  const SETTLE = 1.7;  // local time (in GROW units) when a triangle is solid black

  const easeOut = (t) => 1 - Math.pow(1 - t, 3);
  const easeInOut = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
  const easeInOutInverse = (y) => (y < 0.5 ? Math.cbrt(y / 4) : 1 - Math.cbrt(2 * (1 - y)) / 2);
  const clamp01 = (t) => Math.min(1, Math.max(0, t));

  const createWipe = (originX, originY) => {
    const canvas = document.createElement('canvas');
    canvas.className = 'tri-wipe';
    canvas.setAttribute('aria-hidden', 'true');
    canvas.style.cssText = 'position:fixed;inset:0;width:100%;height:100%;z-index:2147483647;pointer-events:auto;';
    document.body.appendChild(canvas);
    const ctx = setupCanvas(canvas);
    const width = window.innerWidth;
    const height = window.innerHeight;
    const side = Math.max(44, Math.min(86, width / 20));
    const triangles = buildGrid(width, height, side);
    const maxDistance = Math.max(
      Math.hypot(originX, originY), Math.hypot(width - originX, originY),
      Math.hypot(originX, height - originY), Math.hypot(width - originX, height - originY)
    ) + side;

    triangles.forEach((tri) => {
      const distance = Math.hypot(tri.x - originX, tri.y - originY);
      // Start exactly when the eased ring reaches this triangle -> a clean circle.
      tri.delay = easeInOutInverse(clamp01(distance / maxDistance)) * WAVE + Math.random() * JITTER;
      const glint = Math.random() < 0.12;
      tri.alpha = glint ? 0.55 + Math.random() * 0.35 : 0.06 + Math.random() * 0.42;
      tri.tone = glint ? 245 : 120 + Math.random() * 110;
      tri.freq = 14 + Math.random() * 22;
      tri.phase = Math.random() * Math.PI * 2;
    });
    const duration = WAVE + JITTER + GROW * SETTLE;

    // Draw one triangle at local time l (0 = ring just arrived, SETTLE = solid black).
    const drawAt = (tri, l) => {
      if (l <= 0) return;
      const pop = easeOut(clamp01(l / 0.35));
      const settle = easeInOut(clamp01((l - 0.75) / (SETTLE - 0.75)));
      const flicker = l < 0.8 && Math.sin(l * tri.freq + tri.phase) < -0.35 ? 0.35 : 1;
      const alpha = tri.alpha * pop * flicker * (1 - settle) + settle;
      const shade = Math.round(tri.tone + (BG[0] - tri.tone) * settle);
      traceTriangle(ctx, tri, settle > 0.98 ? 1.01 : 0.72 + 0.27 * pop, 0);
      ctx.fillStyle = `rgba(${shade},${shade},${shade},${alpha.toFixed(3)})`;
      ctx.fill();
      if (settle > 0.98) {
        ctx.strokeStyle = ctx.fillStyle; ctx.lineWidth = 1; ctx.stroke();
      } else {
        // Thin glassy outline that fades as the triangle fills.
        const edge = (1 - settle) * (0.55 - 0.35 * pop);
        ctx.strokeStyle = `rgba(255,255,255,${(edge * flicker).toFixed(3)})`;
        ctx.lineWidth = 1;
        ctx.stroke();
      }
    };

    // Faint ring trailing just behind the wave front.
    const drawRing = (elapsed) => {
      const progress = clamp01(elapsed / WAVE);
      if (progress >= 1) return;
      const radius = easeInOut(progress) * maxDistance;
      const fade = 1 - Math.pow(progress, 3);
      ctx.save();
      ctx.lineWidth = 1;
      ctx.strokeStyle = `rgba(255,255,255,${(0.22 * fade).toFixed(3)})`;
      ctx.beginPath(); ctx.arc(originX, originY, Math.max(0, radius - side * 0.9), 0, Math.PI * 2); ctx.stroke();
      ctx.restore();
    };

    const run = (reverse, done) => {
      const start = performance.now();
      const frame = (now) => {
        const elapsed = now - start;
        ctx.clearRect(0, 0, width, height);
        triangles.forEach((tri) => {
          const local = (elapsed - tri.delay) / GROW;
          drawAt(tri, reverse ? SETTLE - Math.max(0, local) : local);
        });
        drawRing(elapsed);
        if (elapsed < duration) requestAnimationFrame(frame);
        else done();
      };
      requestAnimationFrame(frame);
    };

    const fillSolid = () => {
      ctx.fillStyle = `rgb(${BG.join(',')})`;
      ctx.fillRect(0, 0, width, height);
    };

    return { canvas, run, fillSolid };
  };

  let navigating = false;
  const wipeTo = (href, originX, originY) => {
    if (navigating) return;
    navigating = true;
    const wipe = createWipe(originX, originY);
    const go = () => {
      try {
        sessionStorage.setItem(STORAGE_KEY, JSON.stringify({ x: originX / window.innerWidth, y: originY / window.innerHeight }));
      } catch (error) { /* storage unavailable: page just loads without the reveal */ }
      window.location.href = href;
    };
    wipe.run(false, () => { wipe.fillSolid(); go(); });
  };

  const revealIncoming = () => {
    if (!root.classList.contains('tri-wipe-in')) return;
    const wipe = createWipe(incomingOrigin.x * window.innerWidth, incomingOrigin.y * window.innerHeight);
    wipe.fillSolid();
    root.classList.remove('tri-wipe-in');
    wipe.run(true, () => wipe.canvas.remove());
  };

  document.addEventListener('DOMContentLoaded', () => {
    mountMosaic();
    revealIncoming();

    document.querySelectorAll('a[href="resume.html"]').forEach((link) => {
      link.addEventListener('click', (event) => {
        if (reducedMotion || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        const bounds = link.getBoundingClientRect();
        wipeTo(link.href, bounds.left + bounds.width / 2, bounds.top + bounds.height / 2);
      });
    });
  });

  // Coming back with the browser's back button can restore a page still covered by the wipe.
  window.addEventListener('pageshow', (event) => {
    if (!event.persisted) return;
    navigating = false;
    root.classList.remove('tri-wipe-in');
    document.querySelectorAll('.tri-wipe').forEach((canvas) => canvas.remove());
  });
})();
