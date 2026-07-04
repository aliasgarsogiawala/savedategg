// PreserveScene — a cozy build-your-own prehistoric diorama. The player spends
// DNA to place flora, terrain and dinosaurs on a daytime Cretaceous landscape,
// then drags them around. Items are stored in normalised (0..1) coords so a
// preserve looks the same at any window size.
//
// The scene fakes 3D on a 2D canvas: a perspective ground plane with contour
// rows and grass tufts, parallax hill layers that sway with the mouse,
// atmospheric haze that washes out distant items, depth-scaled sprites sorted
// back-to-front, and soft gradient contact shadows under everything.

const TAU = Math.PI * 2;

// Ground band the items live on (normalised y). Roomy, for a big diorama.
const GROUND_TOP = 0.34;
const GROUND_BOT = 0.97;

const hexToRgb = (h) => [
  parseInt(h.slice(1, 3), 16),
  parseInt(h.slice(3, 5), 16),
  parseInt(h.slice(5, 7), 16),
];
const lerpColor = (a, b, t) => {
  const ca = hexToRgb(a);
  const cb = hexToRgb(b);
  return `rgb(${ca.map((v, i) => Math.round(v + (cb[i] - v) * t)).join(",")})`;
};

// Sky keyframes across a 24h day. `sun` is a vertical 0..1 (0 = high, 1 = on
// the horizon); null = night (moon instead). Interpolated by the local clock.
const SKY_KEYS = [
  { h: 0, top: "#0a1230", hor: "#16213f", star: 1.0, sun: null },
  { h: 5, top: "#1b2550", hor: "#3a3a66", star: 0.7, sun: null },
  { h: 7, top: "#5a7fb0", hor: "#f0a85a", star: 0.15, sun: 0.86 },
  { h: 12, top: "#6fb0e6", hor: "#dcebc0", star: 0, sun: 0.16 },
  { h: 17, top: "#6a86b8", hor: "#f0a05a", star: 0.08, sun: 0.8 },
  { h: 19, top: "#39355f", hor: "#e0703c", star: 0.4, sun: 0.96 },
  { h: 21, top: "#141a3a", hor: "#22284a", star: 0.85, sun: null },
  { h: 24, top: "#0a1230", hor: "#16213f", star: 1.0, sun: null },
];

// Which placed dinos are alive, and what each kind eats.
const CARNIVORES = new Set(["trex", "raptor", "ptero"]);
const HERBIVORES = new Set(["stego", "trike", "bronto"]);
const PLANTS = new Set(["fern", "cycad", "bush", "palm", "conifer"]);
const WATER = new Set(["pond"]);
const MEAT = new Set(["meat"]);
const REACH = 0.34; // how far a dino will look for water/food (normalised)
const FEED = 0.09; // how close it must be to drink/eat

// Biome palettes + their signature background feature.
export const SCENERIES = {
  jungle: { g0: "#7fb255", g1: "#4c7a34", hill: "#9cc06a", accent: "volcano", amb: null, tuft: "#3d6428", flies: true },
  volcanic: { g0: "#6a4a3a", g1: "#2a1a14", hill: "#5a4030", accent: "lava", amb: "ash", tuft: "#1f1410", flies: false },
  swamp: { g0: "#5f6a42", g1: "#2f3a26", hill: "#566a45", accent: "water", amb: "fog", tuft: "#242e1c", flies: true },
  desert: { g0: "#e6c688", g1: "#c79a4e", hill: "#d8b46a", accent: "dunes", amb: null, tuft: "#a67c34", flies: false },
  tundra: { g0: "#e6eef4", g1: "#a9c0cf", hill: "#cddde8", accent: "pines", amb: "snow", tuft: "#8fa8b8", flies: false },
};

export class PreserveScene {
  constructor(canvas, { items = [], scenery = "jungle", onPlace, onChange, onSelect } = {}) {
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d");
    this.items = items.map((it) => ({ ...it }));
    this.scenery = SCENERIES[scenery] ? scenery : "jungle";
    this.onPlace = onPlace;
    this.onChange = onChange;
    this.onSelect = onSelect;
    this.placingKey = null; // catalog key currently being placed
    this.selected = -1;
    this.hover = -1;
    this.dragging = false;
    this.mouse = { x: 0, y: 0, inside: false };
    this.t = 0;
    this.clouds = [];
    this.amb = []; // ambient particles (ash / snow / fog)
    this.par = { x: 0, y: 0 }; // smoothed parallax camera offset (from mouse)

    this.resize();

    this._move = (e) => {
      const r = canvas.getBoundingClientRect();
      this.mouse.x = ((e.clientX - r.left) / r.width) * this.w;
      this.mouse.y = ((e.clientY - r.top) / r.height) * this.h;
      this.mouse.inside = true;
      if (this.dragging && this.selected >= 0) {
        const it = this.items[this.selected];
        it.x = this.clampX(this.mouse.x / this.w);
        it.y = this.clampY(this.mouse.y / this.h);
      } else {
        this.hover = this.placingKey ? -1 : this.hitTest(this.mouse.x, this.mouse.y);
      }
      canvas.style.cursor = this.placingKey
        ? "copy"
        : this.dragging
          ? "grabbing"
          : this.hover >= 0
            ? "grab"
            : "default";
    };
    this._down = (e) => {
      this._move(e);
      if (this.placingKey) {
        const px = this.clampX(this.mouse.x / this.w);
        const py = this.clampY(this.mouse.y / this.h);
        const ok = this.onPlace?.(this.placingKey, px, py);
        if (ok) {
          this.items.push({ k: this.placingKey, x: px, y: py });
          this.onChange?.(this.items);
        }
        return;
      }
      const hit = this.hitTest(this.mouse.x, this.mouse.y);
      this.selected = hit;
      this.onSelect?.(hit >= 0);
      this.dragging = hit >= 0;
      if (hit >= 0) {
        // Fold any wander offset into the home position so the sprite stays
        // under the cursor instead of jumping when the drag starts.
        const it = this.items[hit];
        if (it.sim) {
          it.x = this.clampX(it.x + it.sim.ox);
          it.y = this.clampY(it.y + it.sim.oy);
          it.sim.ox = 0;
          it.sim.oy = 0;
        }
      }
    };
    this._up = () => {
      if (this.dragging) this.onChange?.(this.items);
      this.dragging = false;
    };
    this._leave = () => (this.mouse.inside = false);
    this._key = (e) => {
      if ((e.key === "Delete" || e.key === "Backspace") && this.selected >= 0) {
        this.deleteSelected();
      }
    };
    this._resize = () => this.resize();

    canvas.addEventListener("pointermove", this._move);
    canvas.addEventListener("pointerdown", this._down);
    window.addEventListener("pointerup", this._up);
    canvas.addEventListener("pointerleave", this._leave);
    window.addEventListener("keydown", this._key);
    window.addEventListener("resize", this._resize);
  }

  setPlacing(key) {
    this.placingKey = key;
    if (key) {
      this.selected = -1;
      this.onSelect?.(false);
    }
  }

  clearSelection() {
    this.selected = -1;
    this.dragging = false;
    this.onSelect?.(false);
  }

  setScenery(key) {
    if (SCENERIES[key]) {
      this.scenery = key;
      this.amb = [];
    }
  }

  // Sky colours from the user's actual local time of day.
  skyNow() {
    const d = new Date();
    const h = d.getHours() + d.getMinutes() / 60;
    let a = SKY_KEYS[0];
    let b = SKY_KEYS[1];
    for (let i = 0; i < SKY_KEYS.length - 1; i++) {
      if (h >= SKY_KEYS[i].h && h <= SKY_KEYS[i + 1].h) {
        a = SKY_KEYS[i];
        b = SKY_KEYS[i + 1];
        break;
      }
    }
    const t = (h - a.h) / ((b.h - a.h) || 1);
    let sun = null;
    if (a.sun != null && b.sun != null) sun = a.sun + (b.sun - a.sun) * t;
    else if (a.sun != null) sun = a.sun;
    else if (b.sun != null) sun = b.sun;
    return {
      top: lerpColor(a.top, b.top, t),
      hor: lerpColor(a.hor, b.hor, t),
      star: a.star + (b.star - a.star) * t,
      sun,
    };
  }

  deleteSelected() {
    if (this.selected < 0) return;
    this.items.splice(this.selected, 1);
    this.selected = -1;
    this.onSelect?.(false);
    this.onChange?.(this.items);
  }

  clampX(x) {
    return Math.max(0.04, Math.min(0.96, x));
  }
  clampY(y) {
    return Math.max(GROUND_TOP, Math.min(GROUND_BOT, y));
  }

  // Depth scale: items lower on the ground read as nearer (bigger).
  scaleFor(y) {
    const u = Math.min(this.w, this.h) * 0.1;
    return u * (0.5 + ((y - GROUND_TOP) / (GROUND_BOT - GROUND_TOP)) * 0.95);
  }

  // Effective (drawn) position of an item, including any live wander offset.
  posOf(it) {
    const sim = it.sim;
    return { ax: it.x + (sim ? sim.ox : 0), ay: it.y + (sim ? sim.oy : 0) };
  }

  hitTest(px, py) {
    // Topmost (last drawn) first — matched to the draw order, which sorts by
    // the animated position so wandering dinos are clickable where they stand.
    const order = this.items
      .map((_, i) => i)
      .sort((a, b) => this.posOf(this.items[a]).ay - this.posOf(this.items[b]).ay);
    for (let j = order.length - 1; j >= 0; j--) {
      const i = order[j];
      const { ax, ay } = this.posOf(this.items[i]);
      const x = ax * this.w;
      const y = ay * this.h;
      const s = this.scaleFor(ay);
      // Generous click box around the base.
      if (px > x - s * 0.7 && px < x + s * 0.7 && py > y - s * 1.4 && py < y + s * 0.3) {
        return i;
      }
    }
    return -1;
  }

  resize() {
    const c = this.canvas;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.w = c.clientWidth || 800;
    this.h = c.clientHeight || 600;
    c.width = this.w * dpr;
    c.height = this.h * dpr;
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.clouds = [];
    for (let i = 0; i < 4; i++) {
      this.clouds.push({ x: Math.random() * this.w, y: this.h * (0.06 + Math.random() * 0.16), s: 30 + Math.random() * 50, v: 6 + Math.random() * 10, d: 0.4 + Math.random() * 0.6 });
    }
    this.stars = [];
    for (let i = 0; i < 80; i++) {
      this.stars.push({ x: Math.random(), y: Math.random() * 0.85, r: 0.3 + Math.random() * 1.2, p: Math.random() * TAU });
    }
    // Grass tufts / pebbles scattered on the ground plane (normalised coords,
    // depth-scaled at draw time — they're what sells the receding floor).
    this.tufts = [];
    for (let i = 0; i < 110; i++) {
      this.tufts.push({
        x: Math.random(),
        y: GROUND_TOP + 0.015 + Math.random() * (GROUND_BOT - GROUND_TOP),
        ph: Math.random() * TAU,
        kind: Math.random() < 0.75 ? 0 : 1, // 0 = tuft, 1 = pebble
      });
    }
    // Fireflies for jungle/swamp nights.
    this.flies = [];
    for (let i = 0; i < 14; i++) {
      this.flies.push({
        x: Math.random(),
        y: GROUND_TOP + Math.random() * 0.45,
        ph: Math.random() * TAU,
      });
    }
  }

  start() {
    this.running = true;
    this.last = performance.now();
    const loop = (t) => {
      if (!this.running) return;
      const dt = Math.min((t - this.last) / 1000, 0.05);
      this.last = t;
      this.t += dt;
      for (const cl of this.clouds) {
        cl.x += cl.v * dt;
        if (cl.x - cl.s > this.w) cl.x = -cl.s;
      }
      // Ease the parallax camera toward the cursor for a gentle 3D sway.
      const tx = this.mouse.inside ? this.mouse.x / this.w - 0.5 : 0;
      const ty = this.mouse.inside ? this.mouse.y / this.h - 0.5 : 0;
      this.par.x += (tx - this.par.x) * Math.min(1, dt * 3);
      this.par.y += (ty - this.par.y) * Math.min(1, dt * 3);
      this.updateAmbient(dt);
      this.updateLife(dt);
      this.draw();
      this.raf = requestAnimationFrame(loop);
    };
    this.raf = requestAnimationFrame(loop);
  }

  stop() {
    this.running = false;
    cancelAnimationFrame(this.raf);
  }

  destroy() {
    this.stop();
    const c = this.canvas;
    c.removeEventListener("pointermove", this._move);
    c.removeEventListener("pointerdown", this._down);
    window.removeEventListener("pointerup", this._up);
    c.removeEventListener("pointerleave", this._leave);
    window.removeEventListener("keydown", this._key);
    window.removeEventListener("resize", this._resize);
  }

  // ---------------- draw ----------------
  draw() {
    const { ctx } = this;
    const W = this.w;
    const H = this.h;
    const horizon = H * GROUND_TOP;
    const sky = this.skyNow();
    const night = sky.star; // 0 day .. 1 deep night
    const sc = SCENERIES[this.scenery];

    // Sky gradient from the local clock.
    const g = ctx.createLinearGradient(0, 0, 0, horizon);
    g.addColorStop(0, sky.top);
    g.addColorStop(1, sky.hor);
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, W, horizon);

    // Stars at night.
    if (night > 0.05) {
      for (const st of this.stars) {
        const tw = 0.4 + (Math.sin(this.t * 2 + st.p) * 0.5 + 0.5) * 0.6;
        ctx.globalAlpha = night * tw;
        ctx.fillStyle = "#fff";
        ctx.beginPath();
        ctx.arc(st.x * W, st.y * horizon, st.r, 0, TAU);
        ctx.fill();
      }
      ctx.globalAlpha = 1;
    }

    // Sun (day) or moon (night) — drifts a touch with the parallax camera.
    const sx = W * 0.8 - this.par.x * W * 0.015;
    if (sky.sun != null) {
      const sy = horizon * (0.12 + sky.sun * 0.7);
      const sg = ctx.createRadialGradient(sx, sy, 0, sx, sy, 150);
      sg.addColorStop(0, "rgba(255,245,200,0.9)");
      sg.addColorStop(1, "rgba(255,245,200,0)");
      ctx.fillStyle = sg;
      ctx.fillRect(0, 0, W, horizon);
      ctx.fillStyle = "#fff6cf";
      ctx.beginPath();
      ctx.arc(sx, sy, 32, 0, TAU);
      ctx.fill();
    } else {
      const my = horizon * 0.22;
      ctx.fillStyle = "rgba(232,240,255,0.95)";
      ctx.beginPath();
      ctx.arc(sx, my, 24, 0, TAU);
      ctx.fill();
      ctx.fillStyle = sky.top; // crescent shadow
      ctx.beginPath();
      ctx.arc(sx + 9, my - 5, 22, 0, TAU);
      ctx.fill();
    }

    // Clouds (thin out at night), each on its own parallax depth.
    if (night < 0.85) {
      ctx.fillStyle = `rgba(255,255,255,${0.85 * (1 - night)})`;
      for (const cl of this.clouds) {
        this.cloud(cl.x - this.par.x * W * 0.02 * cl.d, cl.y - this.par.y * 8 * cl.d, cl.s);
      }
    }

    // Biome hills + signature backdrop feature (parallax layers).
    this.drawScenery(horizon, night);

    // Ground in the biome's colours.
    const gnd = ctx.createLinearGradient(0, horizon, 0, H);
    gnd.addColorStop(0, sc.g0);
    gnd.addColorStop(1, sc.g1);
    ctx.fillStyle = gnd;
    ctx.fillRect(0, horizon, W, H - horizon);

    // Perspective contour rows — spacing widens toward the viewer so the
    // floor reads as a receding plane instead of a flat wall.
    ctx.strokeStyle = "rgba(255,255,255,0.055)";
    for (let i = 1; i <= 7; i++) {
      const v = Math.pow(i / 7, 1.85);
      const yy = horizon + v * (H - horizon);
      ctx.lineWidth = 0.8 + v * 2;
      ctx.beginPath();
      ctx.moveTo(0, yy);
      ctx.quadraticCurveTo(W / 2, yy + (H - horizon) * 0.03 * (1 - v), W, yy);
      ctx.stroke();
    }
    // Side shading pulls the edges down into shadow — the "bowl" of the diorama.
    const side = ctx.createLinearGradient(0, 0, W, 0);
    side.addColorStop(0, "rgba(0,0,0,0.18)");
    side.addColorStop(0.2, "rgba(0,0,0,0)");
    side.addColorStop(0.8, "rgba(0,0,0,0)");
    side.addColorStop(1, "rgba(0,0,0,0.18)");
    ctx.fillStyle = side;
    ctx.fillRect(0, horizon, W, H - horizon);

    // Atmospheric haze hugging the horizon line.
    const hz = ctx.createLinearGradient(0, horizon, 0, horizon + H * 0.15);
    const hzA = 0.3 * (1 - night * 0.75);
    hz.addColorStop(0, `rgba(222,232,240,${hzA})`);
    hz.addColorStop(1, "rgba(222,232,240,0)");
    ctx.fillStyle = hz;
    ctx.fillRect(0, horizon, W, H * 0.15);

    // Ground detail: tufts of grass / pebbles, depth-scaled + swaying.
    for (const tf of this.tufts) {
      const ts = this.scaleFor(tf.y) * 0.16;
      const gx = tf.x * W;
      const gy = tf.y * H;
      const depth = (tf.y - GROUND_TOP) / (GROUND_BOT - GROUND_TOP);
      ctx.globalAlpha = 0.35 + depth * 0.35;
      if (tf.kind === 1) {
        ctx.fillStyle = sc.tuft;
        ctx.beginPath();
        ctx.ellipse(gx, gy, ts * 0.4, ts * 0.22, 0, 0, TAU);
        ctx.fill();
      } else {
        const swy = Math.sin(this.t * 1.3 + tf.ph) * 0.18;
        ctx.strokeStyle = sc.tuft;
        ctx.lineWidth = Math.max(1, ts * 0.14);
        ctx.lineCap = "round";
        for (let b = -1; b <= 1; b++) {
          ctx.beginPath();
          ctx.moveTo(gx, gy);
          ctx.quadraticCurveTo(
            gx + b * ts * 0.25,
            gy - ts * 0.6,
            gx + b * ts * 0.45 + swy * ts,
            gy - ts * (0.85 + Math.abs(b) * -0.2)
          );
          ctx.stroke();
        }
      }
    }
    ctx.globalAlpha = 1;

    // Items, back to front (sorted on their animated position).
    const order = this.items
      .map((_, i) => i)
      .sort((a, b) => this.posOf(this.items[a]).ay - this.posOf(this.items[b]).ay);
    for (const i of order) {
      const it = this.items[i];
      const sim = it.sim;
      const { ax, ay } = this.posOf(it);
      const x = ax * W;
      const y = ay * H;
      const s = this.scaleFor(ay);
      const depth = (ay - GROUND_TOP) / (GROUND_BOT - GROUND_TOP);
      this.shadow(x, y, s);
      const bobY = sim && sim.state !== "sick" ? Math.sin(sim.bob) * s * 0.02 : 0;
      const fn = DRAW[it.k];
      if (fn) {
        ctx.save();
        // Distant items fade into the haze; sick dinos are ghostly pale.
        let alpha = 0.76 + depth * 0.24;
        if (sim && sim.state === "sick") alpha *= 0.55;
        ctx.globalAlpha = alpha;
        fn(ctx, x, y + bobY, s, this.t, sim);
        ctx.restore();
      }
      if (sim && sim.state !== "happy" && sim.state !== "feeding") {
        this.bubble(x, y - s * 1.7, sim.state, it.k);
      }
      if (i === this.selected) {
        ctx.strokeStyle = "rgba(255,217,138,0.95)";
        ctx.lineWidth = 2.5;
        ctx.setLineDash([7, 6]);
        ctx.lineDashOffset = -this.t * 26;
        ctx.beginPath();
        ctx.ellipse(x, y + 2, s * 0.74, s * 0.24, 0, 0, TAU);
        ctx.stroke();
        ctx.setLineDash([]);
      } else if (i === this.hover && !this.placingKey) {
        ctx.strokeStyle = "rgba(255,255,255,0.35)";
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.ellipse(x, y + 2, s * 0.7, s * 0.22, 0, 0, TAU);
        ctx.stroke();
      }
    }

    // Fireflies on warm nights (jungle / swamp only).
    if (night > 0.35 && sc.flies) {
      for (const f of this.flies) {
        const fx = (f.x + Math.sin(this.t * 0.22 + f.ph) * 0.03) * W;
        const fy = (f.y + Math.sin(this.t * 0.31 + f.ph * 1.7) * 0.02) * H;
        const pulse = Math.sin(this.t * 2.2 + f.ph * 3) * 0.5 + 0.5;
        ctx.globalAlpha = night * pulse * 0.9;
        const fg = ctx.createRadialGradient(fx, fy, 0, fx, fy, 7);
        fg.addColorStop(0, "rgba(216,255,140,0.9)");
        fg.addColorStop(1, "rgba(216,255,140,0)");
        ctx.fillStyle = fg;
        ctx.beginPath();
        ctx.arc(fx, fy, 7, 0, TAU);
        ctx.fill();
      }
      ctx.globalAlpha = 1;
    }

    // Placement ghost.
    if (this.placingKey && this.mouse.inside) {
      const x = this.clampX(this.mouse.x / W) * W;
      const y = this.clampY(this.mouse.y / H) * H;
      const s = this.scaleFor(y / H);
      ctx.globalAlpha = 0.55;
      this.shadow(x, y, s);
      const fn = DRAW[this.placingKey];
      if (fn) fn(ctx, x, y, s, this.t, null);
      ctx.globalAlpha = 1;
    }

    // Ambient weather (ash / snow / fog) drifts over everything.
    this.drawAmbient(horizon);

    // Cool night tint over the whole scene.
    if (night > 0.05) {
      ctx.fillStyle = `rgba(14,20,46,${night * 0.45})`;
      ctx.fillRect(0, 0, W, H);
    }
  }

  shadow(x, y, s) {
    const { ctx } = this;
    ctx.save();
    ctx.translate(x, y);
    ctx.scale(1, 0.32);
    const g = ctx.createRadialGradient(0, 0, 0, 0, 0, s * 0.66);
    g.addColorStop(0, "rgba(0,0,0,0.30)");
    g.addColorStop(0.7, "rgba(0,0,0,0.16)");
    g.addColorStop(1, "rgba(0,0,0,0)");
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(0, 0, s * 0.66, 0, TAU);
    ctx.fill();
    ctx.restore();
  }

  cloud(x, y, s) {
    const { ctx } = this;
    ctx.beginPath();
    ctx.arc(x, y, s * 0.5, 0, TAU);
    ctx.arc(x + s * 0.5, y + s * 0.08, s * 0.4, 0, TAU);
    ctx.arc(x - s * 0.5, y + s * 0.1, s * 0.35, 0, TAU);
    ctx.arc(x, y + s * 0.18, s * 0.45, 0, TAU);
    ctx.fill();
  }

  drawScenery(horizon, night) {
    const { ctx } = this;
    const W = this.w;
    const sc = SCENERIES[this.scenery];
    const parx = this.par.x * W;
    const pary = this.par.y;

    // Far ridge — washed out by distance, barely moves with the camera.
    ctx.save();
    ctx.translate(-parx * 0.012, -pary * 3);
    ctx.fillStyle = lerpColor(sc.hill, "#dfe8ef", 0.45);
    ctx.beginPath();
    ctx.moveTo(-30, horizon);
    for (let x = -30; x <= W + 30; x += 60) {
      ctx.lineTo(x, horizon - (Math.sin(x * 0.004 + 2) * 0.5 + 0.5) * horizon * 0.2 - 10);
    }
    ctx.lineTo(W + 30, horizon);
    ctx.closePath();
    ctx.fill();
    ctx.restore();

    // Near hills + the biome's signature accent sway more — parallax depth.
    ctx.save();
    ctx.translate(-parx * 0.03, -pary * 6);

    ctx.fillStyle = sc.hill;
    ctx.beginPath();
    ctx.moveTo(-40, horizon + 2);
    for (let x = -40; x <= W + 40; x += 50) {
      ctx.lineTo(x, horizon - (Math.sin(x * 0.01) * 0.5 + 0.5) * horizon * 0.12 - 6);
    }
    ctx.lineTo(W + 40, horizon + 2);
    ctx.closePath();
    ctx.fill();

    const vx = W * 0.72;
    const vh = horizon * 0.42;
    if (sc.accent === "volcano" || sc.accent === "lava") {
      ctx.fillStyle = sc.accent === "lava" ? "#3a2018" : "#6f7f55";
      ctx.beginPath();
      ctx.moveTo(vx - vh, horizon + 2);
      ctx.lineTo(vx - vh * 0.22, horizon - vh);
      ctx.lineTo(vx + vh * 0.22, horizon - vh);
      ctx.lineTo(vx + vh, horizon + 2);
      ctx.closePath();
      ctx.fill();
      if (sc.accent === "lava") {
        ctx.fillStyle = "rgba(255,110,40,0.9)";
        ctx.beginPath();
        ctx.ellipse(vx, horizon - vh, vh * 0.22, vh * 0.05, 0, 0, TAU);
        ctx.fill();
        ctx.strokeStyle = "rgba(255,90,30,0.7)";
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.moveTo(vx - vh * 0.1, horizon - vh);
        ctx.lineTo(vx - vh * 0.3, horizon - vh * 0.4);
        ctx.stroke();
      } else {
        ctx.fillStyle = "rgba(120,120,120,0.5)";
        ctx.beginPath();
        ctx.ellipse(vx, horizon - vh, vh * 0.22, vh * 0.05, 0, 0, TAU);
        ctx.fill();
      }
    } else if (sc.accent === "water") {
      // A still lake along the horizon.
      ctx.fillStyle = night > 0.4 ? "#1d3550" : "#4f86a4";
      ctx.fillRect(-40, horizon, W + 80, this.h * 0.06);
      ctx.fillStyle = "rgba(255,255,255,0.15)";
      ctx.fillRect(-40, horizon + 4, W + 80, 2);
    } else if (sc.accent === "dunes") {
      ctx.fillStyle = sc.hill;
      for (let i = 0; i < 3; i++) {
        ctx.beginPath();
        ctx.ellipse(W * (0.25 + i * 0.28), horizon + 2, W * 0.22, horizon * 0.16, 0, Math.PI, TAU);
        ctx.fill();
      }
    } else if (sc.accent === "pines") {
      ctx.fillStyle = "#5a7466";
      for (let i = 0; i < 9; i++) {
        const px = (i / 8) * W;
        const ph = horizon * (0.16 + (i % 3) * 0.04);
        ctx.beginPath();
        ctx.moveTo(px, horizon + 2);
        ctx.lineTo(px - ph * 0.4, horizon + 2);
        ctx.lineTo(px, horizon - ph);
        ctx.lineTo(px + ph * 0.4, horizon + 2);
        ctx.closePath();
        ctx.fill();
      }
    }
    ctx.restore();
  }

  // ---------------- the living ecosystem ----------------
  ensureSim(it) {
    if (!it.sim) {
      it.sim = {
        hunger: 0.7 + Math.random() * 0.3,
        thirst: 0.7 + Math.random() * 0.3,
        health: 1,
        ox: 0, oy: 0, // wander offset from home
        wx: 0, wy: 0, // current wander goal
        wt: Math.random() * 3,
        bob: Math.random() * TAU,
        dir: Math.random() < 0.5 ? -1 : 1, // which way it faces (-1 = left)
        gait: Math.random() * TAU, // walk-cycle clock
        amp: 0, // walk-cycle amplitude, eases in/out with movement
        state: "happy",
      };
    }
    return it.sim;
  }

  nearestRes(it, list) {
    let best = null;
    let bd = Infinity;
    for (const r of list) {
      const d = Math.hypot(r.x - it.x, r.y - it.y);
      if (d < bd) {
        bd = d;
        best = r;
      }
    }
    return best ? { it: best, d: bd } : null;
  }

  updateLife(dt) {
    const ponds = [];
    const plants = [];
    const meats = [];
    for (const it of this.items) {
      if (WATER.has(it.k)) ponds.push(it);
      else if (PLANTS.has(it.k)) plants.push(it);
      else if (MEAT.has(it.k)) meats.push(it);
    }

    for (const it of this.items) {
      const carn = CARNIVORES.has(it.k);
      const herb = HERBIVORES.has(it.k);
      if (!carn && !herb) continue;
      const s = this.ensureSim(it);
      const pox = s.ox;
      const poy = s.oy;

      // Needs tick down over time.
      s.hunger = Math.max(0, s.hunger - dt * 0.016);
      s.thirst = Math.max(0, s.thirst - dt * 0.02);

      const nw = this.nearestRes(it, ponds);
      const nf = this.nearestRes(it, carn ? meats : plants);
      const lx = it.x + s.ox;
      const ly = it.y + s.oy;

      // Decide where to go: chase the more pressing unmet need if one's in reach.
      let target = null;
      const wantW = s.thirst < 0.5 && nw && nw.d < REACH;
      const wantF = s.hunger < 0.5 && nf && nf.d < REACH;
      if (wantW && (!wantF || s.thirst <= s.hunger)) target = nw.it;
      else if (wantF) target = nf.it;

      let eating = false;
      let drinking = false;
      if (s.health < 0.18) {
        // Collapsed — barely stirs until rescued.
      } else if (target) {
        const dx = target.x - lx;
        const dy = target.y - ly;
        const d = Math.hypot(dx, dy) || 1;
        if (d < FEED) {
          if (WATER.has(target.k)) {
            s.thirst = Math.min(1, s.thirst + dt * 0.55);
            drinking = true;
          } else {
            s.hunger = Math.min(1, s.hunger + dt * 0.55);
            eating = true;
          }
          // Face the meal.
          if (Math.abs(dx) > 0.01) s.dir = dx > 0 ? 1 : -1;
        } else {
          s.ox += (dx / d) * 0.05 * dt;
          s.oy += (dy / d) * 0.05 * dt;
        }
      } else {
        // Content — amble around home.
        s.wt -= dt;
        if (s.wt <= 0) {
          s.wt = 2 + Math.random() * 3;
          s.wx = (Math.random() - 0.5) * 0.08;
          s.wy = (Math.random() - 0.5) * 0.05;
        }
        s.ox += (s.wx - s.ox) * 0.6 * dt;
        s.oy += (s.wy - s.oy) * 0.6 * dt;
      }

      // Keep them on their patch of ground.
      s.ox = Math.max(-0.18, Math.min(0.18, s.ox));
      s.oy = Math.max(GROUND_TOP, Math.min(GROUND_BOT, it.y + s.oy)) - it.y;

      // Track heading + walk cycle for the artwork: legs swing while moving,
      // the sprite flips to face its direction of travel.
      const mdx = s.ox - pox;
      const mdy = s.oy - poy;
      const moving = Math.hypot(mdx, mdy) / Math.max(dt, 1e-4) > 0.004;
      if (Math.abs(mdx) > 1e-5) s.dir = mdx > 0 ? 1 : -1;
      s.amp += ((moving ? 1 : 0) - s.amp) * Math.min(1, dt * 5);
      s.gait += dt * (2.5 + s.amp * 6.5);

      // Health responds to whether needs are met.
      if (s.hunger > 0.25 && s.thirst > 0.25) s.health = Math.min(1, s.health + dt * 0.05);
      else if (s.hunger <= 0.001 || s.thirst <= 0.001) s.health = Math.max(0, s.health - dt * 0.04);

      s.bob += dt * 4;
      s.eating = eating;
      s.drinking = drinking;
      s.state =
        s.health < 0.25 ? "sick" :
        s.thirst < 0.3 ? "thirsty" :
        s.hunger < 0.3 ? "hungry" :
        eating || drinking ? "feeding" : "happy";
    }
  }

  bubble(x, y, state, k) {
    const e =
      state === "thirsty" ? "💧" :
      state === "hungry" ? (CARNIVORES.has(k) ? "🍖" : "🌿") :
      state === "sick" ? "💀" : "";
    if (!e) return;
    const { ctx } = this;
    ctx.fillStyle = "rgba(0,0,0,0.18)";
    ctx.beginPath();
    ctx.arc(x + 2, y + 3, 13, 0, TAU);
    ctx.fill();
    ctx.fillStyle = "rgba(255,255,255,0.92)";
    ctx.beginPath();
    ctx.arc(x, y, 13, 0, TAU);
    ctx.fill();
    ctx.beginPath();
    ctx.moveTo(x - 5, y + 11);
    ctx.lineTo(x, y + 18);
    ctx.lineTo(x + 5, y + 11);
    ctx.closePath();
    ctx.fill();
    ctx.font = "15px serif";
    ctx.textAlign = "center";
    ctx.fillText(e, x, y + 5);
  }

  updateAmbient(dt) {
    const sc = SCENERIES[this.scenery];
    if (!sc.amb) {
      this.amb.length = 0;
      return;
    }
    const W = this.w;
    const H = this.h;
    const rate = sc.amb === "fog" ? 1 : 8;
    if (Math.random() < dt * rate && this.amb.length < 120) {
      if (sc.amb === "ash") this.amb.push({ x: Math.random() * W, y: -10, vx: -10 + Math.random() * 26, vy: 18 + Math.random() * 26, r: 1 + Math.random() * 2, sway: Math.random() * TAU });
      else if (sc.amb === "snow") this.amb.push({ x: Math.random() * W, y: -10, vx: -8 + Math.random() * 16, vy: 24 + Math.random() * 26, r: 1.5 + Math.random() * 2.5, sway: Math.random() * TAU });
      else this.amb.push({ x: -120, y: H * (0.45 + Math.random() * 0.45), vx: 12 + Math.random() * 14, vy: 0, r: 60 + Math.random() * 80, sway: 0, fog: true });
    }
    for (const a of this.amb) {
      a.sway += dt;
      a.x += (a.vx + Math.sin(a.sway) * (a.fog ? 0 : 7)) * dt;
      a.y += a.vy * dt;
    }
    this.amb = this.amb.filter((a) => a.y < H + 20 && a.x < W + 160);
  }

  drawAmbient() {
    const { ctx } = this;
    const sc = SCENERIES[this.scenery];
    if (!sc.amb) return;
    if (sc.amb === "fog") {
      ctx.fillStyle = "rgba(200,210,200,0.10)";
      for (const a of this.amb) {
        ctx.beginPath();
        ctx.ellipse(a.x, a.y, a.r, a.r * 0.3, 0, 0, TAU);
        ctx.fill();
      }
      return;
    }
    ctx.fillStyle = sc.amb === "ash" ? "rgba(120,110,100,0.6)" : "rgba(255,255,255,0.85)";
    for (const a of this.amb) {
      ctx.beginPath();
      ctx.arc(a.x, a.y, a.r, 0, TAU);
      ctx.fill();
    }
  }
}

// ---------------- artwork ----------------
// Each draw fn anchors at (x, y) = the item's base on the ground, scale s.
// Dinos additionally take `sim` (may be null for the placement ghost) and are
// drawn facing LEFT in local space — the sprite flips to face sim.dir.

function leaf(ctx, x, y, len, ang, w, color) {
  ctx.strokeStyle = color;
  ctx.lineWidth = w;
  ctx.lineCap = "round";
  ctx.beginPath();
  ctx.moveTo(x, y);
  ctx.quadraticCurveTo(
    x + Math.cos(ang) * len * 0.5,
    y + Math.sin(ang) * len * 0.5 - len * 0.2,
    x + Math.cos(ang) * len,
    y + Math.sin(ang) * len
  );
  ctx.stroke();
}

// Vertical top-lit body gradient (local coords — call after translate()).
function vg(ctx, top, bot, c0, c1) {
  const g = ctx.createLinearGradient(0, top, 0, bot);
  g.addColorStop(0, c0);
  g.addColorStop(1, c1);
  return g;
}

// A friendly dino eye with an optional sleepy blink.
function eye(ctx, x, y, r, closed) {
  if (closed) {
    ctx.strokeStyle = "#26210f";
    ctx.lineWidth = Math.max(1, r * 0.5);
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.moveTo(x - r * 0.9, y);
    ctx.quadraticCurveTo(x, y + r * 0.9, x + r * 0.9, y);
    ctx.stroke();
    return;
  }
  ctx.fillStyle = "#f8f4e4";
  ctx.beginPath();
  ctx.ellipse(x, y, r * 1.05, r * 1.25, 0, 0, TAU);
  ctx.fill();
  ctx.fillStyle = "#26210f";
  ctx.beginPath();
  ctx.arc(x - r * 0.22, y + r * 0.12, r * 0.62, 0, TAU);
  ctx.fill();
  ctx.fillStyle = "rgba(255,255,255,0.95)";
  ctx.beginPath();
  ctx.arc(x - r * 0.4, y - r * 0.2, r * 0.24, 0, TAU);
  ctx.fill();
}

// One leg: a bowed capsule from hip (hx,hy) to a foot on the ground, with a
// toe flick. `swing` steps the foot along x, `lift` raises it mid-stride.
function leg(ctx, hx, hy, w, color, swing = 0, lift = 0) {
  const fx = hx + swing;
  const fy = -lift;
  ctx.strokeStyle = color;
  ctx.lineCap = "round";
  ctx.lineWidth = w;
  ctx.beginPath();
  ctx.moveTo(hx, hy);
  ctx.quadraticCurveTo(hx + w * 0.5, (hy + fy) * 0.5, fx, fy);
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(fx + w * 0.05, fy);
  ctx.lineTo(fx - w * 0.8, fy - lift * 0.1);
  ctx.stroke();
}

// Stego back plate — a rounded kite.
function plateShape(ctx, x, y, r) {
  ctx.beginPath();
  ctx.moveTo(x - r * 0.55, y);
  ctx.quadraticCurveTo(x - r * 0.5, y - r * 1.05, x, y - r * 1.3);
  ctx.quadraticCurveTo(x + r * 0.5, y - r * 1.05, x + r * 0.55, y);
  ctx.closePath();
  ctx.fill();
}

// Shared per-frame animation inputs for a dino.
function animOf(sim, t) {
  const ph = sim?.bob ?? 0;
  const feeding = !!(sim && (sim.eating || sim.drinking));
  return {
    flip: (sim?.dir ?? -1) > 0 ? -1 : 1, // art faces left; flip to face right
    g: sim?.gait ?? 0,
    amp: sim?.amp ?? 0,
    ph,
    feeding,
    // 0..~0.7 head-drop factor while eating/drinking, with a gentle nibble.
    dip: feeding ? 0.55 + Math.sin(t * 5 + ph) * 0.12 : 0,
    blink: sim?.state === "sick" || Math.sin(t * 1.7 + ph * 2.3) > 0.975,
  };
}

const DRAW = {
  fern(ctx, x, y, s, t) {
    const swy = Math.sin((t || 0) * 1.2 + x * 0.02) * 0.05;
    for (let i = 0; i < 7; i++) {
      const a = -Math.PI / 2 + (i - 3) * 0.34 + swy;
      leaf(ctx, x, y, s * 0.95, a, s * 0.08, i % 2 ? "#5f9e3c" : "#74b94c");
    }
  },
  cycad(ctx, x, y, s, t) {
    ctx.fillStyle = "#6b4a2a";
    ctx.fillRect(x - s * 0.08, y - s * 0.35, s * 0.16, s * 0.36);
    const swy = Math.sin((t || 0) * 1.1 + x * 0.03) * 0.04;
    for (let i = 0; i < 9; i++) {
      const a = -Math.PI / 2 + (i - 4) * 0.26 + swy;
      leaf(ctx, x, y - s * 0.32, s * 0.7, a, s * 0.07, "#4e8a36");
    }
  },
  bush(ctx, x, y, s) {
    const blobs = [[0, -0.3, 0.5], [-0.35, -0.18, 0.38], [0.35, -0.2, 0.4], [0, -0.6, 0.42]];
    for (const [bx, by, br] of blobs) {
      ctx.fillStyle = by < -0.4 ? "#7fc04f" : "#5fa03a";
      ctx.beginPath();
      ctx.arc(x + bx * s, y + by * s, br * s, 0, TAU);
      ctx.fill();
    }
  },
  palm(ctx, x, y, s, t) {
    ctx.strokeStyle = "#7a5630";
    ctx.lineWidth = s * 0.12;
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.quadraticCurveTo(x + s * 0.18, y - s * 0.8, x + s * 0.08, y - s * 1.4);
    ctx.stroke();
    const tx = x + s * 0.08, ty = y - s * 1.4;
    const swy = Math.sin((t || 0) * 1.4 + x * 0.02) * 0.06;
    for (let i = 0; i < 7; i++) {
      const a = Math.PI + 0.25 + (i / 6) * (Math.PI - 0.5) + swy;
      leaf(ctx, tx, ty, s * 0.85, a, s * 0.07, i % 2 ? "#4e8a36" : "#5fa544");
    }
    ctx.fillStyle = "#caa24a";
    ctx.beginPath();
    ctx.arc(tx - s * 0.06, ty + s * 0.06, s * 0.07, 0, TAU);
    ctx.arc(tx + s * 0.08, ty + s * 0.05, s * 0.06, 0, TAU);
    ctx.fill();
  },
  conifer(ctx, x, y, s) {
    ctx.fillStyle = "#6b4a2a";
    ctx.fillRect(x - s * 0.05, y - s * 0.2, s * 0.1, s * 0.22);
    for (let i = 0; i < 3; i++) {
      const ty = y - s * 0.18 - i * s * 0.42;
      const tw = s * (0.5 - i * 0.12);
      ctx.fillStyle = i === 2 ? "#4f8c3a" : "#447c33";
      ctx.beginPath();
      ctx.moveTo(x, ty - s * 0.7);
      ctx.lineTo(x - tw, ty);
      ctx.lineTo(x + tw, ty);
      ctx.closePath();
      ctx.fill();
    }
  },
  rock(ctx, x, y, s) {
    ctx.fillStyle = "#8b9088";
    ctx.beginPath();
    ctx.ellipse(x, y - s * 0.18, s * 0.42, s * 0.3, 0, 0, TAU);
    ctx.fill();
    ctx.fillStyle = "#aab0a5";
    ctx.beginPath();
    ctx.ellipse(x - s * 0.12, y - s * 0.28, s * 0.16, s * 0.1, 0, 0, TAU);
    ctx.fill();
  },
  boulder(ctx, x, y, s) {
    ctx.fillStyle = "#777c73";
    ctx.beginPath();
    ctx.moveTo(x - s * 0.5, y);
    ctx.lineTo(x - s * 0.5, y - s * 0.4);
    ctx.lineTo(x - s * 0.2, y - s * 0.62);
    ctx.lineTo(x + s * 0.3, y - s * 0.58);
    ctx.lineTo(x + s * 0.52, y - s * 0.28);
    ctx.lineTo(x + s * 0.5, y);
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = "rgba(0,0,0,0.2)";
    ctx.lineWidth = s * 0.03;
    ctx.beginPath();
    ctx.moveTo(x - s * 0.1, y - s * 0.6);
    ctx.lineTo(x - s * 0.02, y - s * 0.2);
    ctx.lineTo(x + s * 0.2, y - s * 0.05);
    ctx.stroke();
  },
  pond(ctx, x, y, s, t) {
    ctx.fillStyle = "#2c6a92";
    ctx.beginPath();
    ctx.ellipse(x, y - s * 0.03, s * 0.64, s * 0.27, 0, 0, TAU);
    ctx.fill();
    const wg = ctx.createRadialGradient(x, y - s * 0.08, 0, x, y - s * 0.08, s * 0.55);
    wg.addColorStop(0, "#8fd0ec");
    wg.addColorStop(1, "#3f93c4");
    ctx.fillStyle = wg;
    ctx.beginPath();
    ctx.ellipse(x, y - s * 0.08, s * 0.52, s * 0.19, 0, 0, TAU);
    ctx.fill();
    ctx.strokeStyle = "rgba(255,255,255,0.6)";
    ctx.lineWidth = s * 0.02;
    const r = (Math.sin(t * 1.5) * 0.5 + 0.5) * s * 0.4;
    ctx.beginPath();
    ctx.ellipse(x, y - s * 0.08, r, r * 0.36, 0, 0, TAU);
    ctx.stroke();
    // Sparkle glints drifting on the surface.
    ctx.fillStyle = "rgba(255,255,255,0.7)";
    for (let i = 0; i < 3; i++) {
      const gx = x + Math.sin(t * 0.9 + i * 2.1) * s * 0.3;
      const gy = y - s * 0.1 + Math.cos(t * 0.7 + i * 1.4) * s * 0.06;
      ctx.fillRect(gx, gy, s * 0.05, s * 0.012);
    }
  },
  nest(ctx, x, y, s) {
    ctx.strokeStyle = "#6b4a2a";
    ctx.lineWidth = s * 0.12;
    ctx.lineCap = "round";
    for (let i = 0; i < 8; i++) {
      const a = Math.PI * (0.1 + (i / 7) * 0.8);
      const nx = x + Math.cos(a) * s * 0.5;
      const ny = y - s * 0.05 + Math.sin(a) * s * 0.16;
      ctx.beginPath();
      ctx.moveTo(nx - s * 0.1, ny);
      ctx.lineTo(nx + s * 0.1, ny - s * 0.02);
      ctx.stroke();
    }
    for (let i = -1; i <= 1; i++) {
      ctx.fillStyle = "#dfe9b8";
      ctx.beginPath();
      ctx.ellipse(x + i * s * 0.22, y - s * 0.18, s * 0.13, s * 0.17, i * 0.2, 0, TAU);
      ctx.fill();
      ctx.strokeStyle = "#b6c187";
      ctx.lineWidth = s * 0.02;
      ctx.stroke();
    }
  },
  meat(ctx, x, y, s) {
    // A meaty chunk on a bone — carnivore feeding station.
    ctx.strokeStyle = "#efe6d2";
    ctx.lineWidth = s * 0.12;
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.moveTo(x - s * 0.3, y - s * 0.05);
    ctx.lineTo(x + s * 0.35, y - s * 0.3);
    ctx.stroke();
    ctx.fillStyle = "#efe6d2";
    for (const [bx, by] of [[-0.34, 0], [0.4, -0.32]]) {
      ctx.beginPath();
      ctx.arc(x + bx * s, y + by * s, s * 0.08, 0, TAU);
      ctx.arc(x + bx * s + s * 0.06, y + by * s, s * 0.08, 0, TAU);
      ctx.fill();
    }
    ctx.fillStyle = "#a63a32";
    ctx.beginPath();
    ctx.ellipse(x, y - s * 0.2, s * 0.26, s * 0.2, -0.3, 0, TAU);
    ctx.fill();
    ctx.fillStyle = "#c45a4e";
    ctx.beginPath();
    ctx.ellipse(x - s * 0.06, y - s * 0.26, s * 0.1, s * 0.07, -0.3, 0, TAU);
    ctx.fill();
  },

  // ---------------- the residents ----------------
  trex(ctx, x, y, s, t, sim) {
    const { flip, g, amp, ph, feeding, dip, blink } = animOf(sim, t);
    // A rare, mighty (adorable) roar when it isn't busy eating.
    const roar = !feeding && sim ? Math.pow(Math.max(0, Math.sin(t * 0.5 + ph)), 12) : 0;
    ctx.save();
    ctx.translate(x, y);
    ctx.scale(flip, 1);

    const hide = vg(ctx, -s * 1.9, 0, "#8ea254", "#54622f");
    const dark = "#42501f";
    const mid = "#5f7034";

    // Far leg, stepping opposite the near one.
    leg(ctx, s * 0.16, -s * 0.72, s * 0.2, dark,
      Math.sin(g + Math.PI) * amp * s * 0.24,
      Math.max(0, Math.sin(g + Math.PI + 1.2)) * amp * s * 0.12);

    // Tail — heavy counterweight with a lazy sway.
    const sway = Math.sin(t * 1.4 + ph) * s * 0.07;
    ctx.fillStyle = hide;
    ctx.beginPath();
    ctx.moveTo(s * 0.18, -s * 1.12);
    ctx.quadraticCurveTo(s * 0.95, -s * 1.05, s * 1.55, -s * 0.62 + sway);
    ctx.quadraticCurveTo(s * 0.9, -s * 0.6, s * 0.22, -s * 0.62);
    ctx.closePath();
    ctx.fill();

    // Torso — deep chest, leaning into the hunt.
    ctx.beginPath();
    ctx.ellipse(-s * 0.02, -s * 0.92, s * 0.5, s * 0.46, -0.18, 0, TAU);
    ctx.fill();
    ctx.fillStyle = "#d3dca2";
    ctx.beginPath();
    ctx.ellipse(-s * 0.1, -s * 0.72, s * 0.34, s * 0.24, -0.15, 0, TAU);
    ctx.fill();

    // Back stripes.
    ctx.strokeStyle = "rgba(40,52,16,0.5)";
    ctx.lineWidth = s * 0.045;
    ctx.lineCap = "round";
    for (let i = 0; i < 3; i++) {
      const bx = s * (0.28 - i * 0.2);
      ctx.beginPath();
      ctx.moveTo(bx, -s * 1.3);
      ctx.quadraticCurveTo(bx + s * 0.1, -s * 1.12, bx + s * 0.04, -s * 0.98);
      ctx.stroke();
    }

    // Near leg — big drumstick thigh + shin.
    ctx.fillStyle = hide;
    ctx.beginPath();
    ctx.ellipse(s * 0.1, -s * 0.62, s * 0.24, s * 0.3, 0.15, 0, TAU);
    ctx.fill();
    leg(ctx, s * 0.12, -s * 0.5, s * 0.17, mid,
      Math.sin(g) * amp * s * 0.24,
      Math.max(0, Math.sin(g + 1.2)) * amp * s * 0.12);

    // Tiny arms — famously useless.
    ctx.strokeStyle = mid;
    ctx.lineWidth = s * 0.07;
    ctx.beginPath();
    ctx.moveTo(-s * 0.32, -s * 0.95);
    ctx.quadraticCurveTo(-s * 0.44, -s * 0.9, -s * 0.46, -s * 0.8);
    ctx.stroke();

    // Neck + head (drops to feed, tips back to roar).
    const hx = -s * 0.42;
    const hy = -s * (1.5 - dip * 0.9 + roar * 0.12);
    ctx.strokeStyle = hide;
    ctx.lineWidth = s * 0.3;
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.moveTo(-s * 0.18, -s * 1.1);
    ctx.quadraticCurveTo(-s * 0.3, -s * 1.32, hx + s * 0.1, hy + s * 0.05);
    ctx.stroke();

    ctx.save();
    ctx.translate(hx, hy);
    ctx.rotate(-dip * 0.55 + roar * 0.3);
    const open = Math.max(feeding ? (Math.sin(t * 7) * 0.5 + 0.5) * 0.5 : 0, roar * 0.75);
    // Skull + snout.
    ctx.fillStyle = hide;
    ctx.beginPath();
    ctx.ellipse(0, -s * 0.04, s * 0.3, s * 0.2, 0, 0, TAU);
    ctx.fill();
    ctx.beginPath();
    ctx.moveTo(-s * 0.05, -s * 0.2);
    ctx.quadraticCurveTo(-s * 0.5, -s * 0.22, -s * 0.55, -s * 0.02);
    ctx.lineTo(-s * 0.05, s * 0.06);
    ctx.closePath();
    ctx.fill();
    // Teeth along the upper lip.
    ctx.fillStyle = "#f2eedd";
    for (let i = 0; i < 4; i++) {
      const tx = -s * (0.14 + i * 0.1);
      ctx.beginPath();
      ctx.moveTo(tx, s * 0.02);
      ctx.lineTo(tx - s * 0.03, s * 0.09);
      ctx.lineTo(tx - s * 0.06, s * 0.02);
      ctx.closePath();
      ctx.fill();
    }
    // Lower jaw, hinged.
    ctx.save();
    ctx.translate(-s * 0.02, s * 0.05);
    ctx.rotate(-open * 0.7);
    ctx.fillStyle = mid;
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.quadraticCurveTo(-s * 0.3, s * 0.02, -s * 0.45, -s * 0.01);
    ctx.lineTo(-s * 0.4, s * 0.1);
    ctx.quadraticCurveTo(-s * 0.1, s * 0.14, 0, s * 0.08);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
    // Brow ridge + eye + nostril.
    ctx.fillStyle = dark;
    ctx.beginPath();
    ctx.ellipse(-s * 0.06, -s * 0.17, s * 0.09, s * 0.045, -0.2, 0, TAU);
    ctx.fill();
    eye(ctx, -s * 0.08, -s * 0.1, s * 0.05, blink);
    ctx.fillStyle = dark;
    ctx.beginPath();
    ctx.arc(-s * 0.46, -s * 0.08, s * 0.02, 0, TAU);
    ctx.fill();
    ctx.restore();

    ctx.restore();
  },

  raptor(ctx, x, y, s0, t, sim) {
    const s = s0 * 0.92;
    const { flip, g, amp, ph, feeding, dip, blink } = animOf(sim, t);
    ctx.save();
    ctx.translate(x, y);
    ctx.scale(flip, 1);

    const hide = vg(ctx, -s * 1.4, 0, "#c87a42", "#8a4a24");
    const dark = "#6b3a1c";
    const mid = "#a05a2e";
    const crest = "#7a4020";

    // Far leg — raptors take long, springy strides.
    leg(ctx, s * 0.14, -s * 0.55, s * 0.11, dark,
      Math.sin(g + Math.PI) * amp * s * 0.3,
      Math.max(0, Math.sin(g + Math.PI + 1.2)) * amp * s * 0.14);

    // Long stiff tail with a feather fan at the tip.
    const sway = Math.sin(t * 2.2 + ph) * s * 0.05;
    ctx.fillStyle = hide;
    ctx.beginPath();
    ctx.moveTo(s * 0.2, -s * 0.82);
    ctx.quadraticCurveTo(s * 0.9, -s * 0.95, s * 1.45, -s * 0.88 + sway);
    ctx.quadraticCurveTo(s * 0.9, -s * 0.75, s * 0.22, -s * 0.55);
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = crest;
    ctx.lineWidth = s * 0.05;
    ctx.lineCap = "round";
    for (let i = -1; i <= 1; i++) {
      ctx.beginPath();
      ctx.moveTo(s * 1.42, -s * 0.86 + sway);
      ctx.lineTo(s * (1.6 + 0.04 * i), -s * (0.86 + i * 0.14) + sway);
      ctx.stroke();
    }

    // Body.
    ctx.fillStyle = hide;
    ctx.beginPath();
    ctx.ellipse(-s * 0.05, -s * 0.68, s * 0.42, s * 0.26, -0.1, 0, TAU);
    ctx.fill();
    ctx.fillStyle = "#eed2a0";
    ctx.beginPath();
    ctx.ellipse(-s * 0.08, -s * 0.58, s * 0.3, s * 0.13, -0.08, 0, TAU);
    ctx.fill();

    // Tiger stripes down the back.
    ctx.strokeStyle = "rgba(74,36,12,0.55)";
    ctx.lineWidth = s * 0.04;
    for (let i = 0; i < 3; i++) {
      const bx = s * (0.22 - i * 0.17);
      ctx.beginPath();
      ctx.moveTo(bx, -s * 0.92);
      ctx.quadraticCurveTo(bx + s * 0.07, -s * 0.8, bx + s * 0.03, -s * 0.68);
      ctx.stroke();
    }

    // Near leg + the sickle claw it's famous for.
    const nsw = Math.sin(g) * amp * s * 0.3;
    const nlf = Math.max(0, Math.sin(g + 1.2)) * amp * s * 0.14;
    leg(ctx, s * 0.1, -s * 0.52, s * 0.11, mid, nsw, nlf);
    ctx.strokeStyle = "#f2eedd";
    ctx.lineWidth = s * 0.035;
    ctx.beginPath();
    ctx.moveTo(s * 0.1 + nsw - s * 0.03, -nlf - s * 0.08);
    ctx.quadraticCurveTo(s * 0.1 + nsw - s * 0.12, -nlf - s * 0.14, s * 0.1 + nsw - s * 0.14, -nlf - s * 0.05);
    ctx.stroke();

    // Feathered little arm.
    ctx.strokeStyle = mid;
    ctx.lineWidth = s * 0.06;
    ctx.beginPath();
    ctx.moveTo(-s * 0.22, -s * 0.72);
    ctx.lineTo(-s * 0.4, -s * 0.58);
    ctx.stroke();
    ctx.strokeStyle = crest;
    ctx.lineWidth = s * 0.035;
    for (let i = 0; i < 2; i++) {
      ctx.beginPath();
      ctx.moveTo(-s * (0.3 + i * 0.05), -s * (0.66 - i * 0.03));
      ctx.lineTo(-s * (0.28 + i * 0.05), -s * (0.52 - i * 0.03));
      ctx.stroke();
    }

    // Neck + head.
    const hx = -s * 0.68;
    const hy = -s * (1.12 - dip * 0.62);
    ctx.strokeStyle = hide;
    ctx.lineWidth = s * 0.14;
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.moveTo(-s * 0.32, -s * 0.78);
    ctx.quadraticCurveTo(-s * 0.52, -s * 0.98, hx + s * 0.06, hy + s * 0.04);
    ctx.stroke();

    ctx.save();
    ctx.translate(hx, hy);
    ctx.rotate(-dip * 0.5);
    const open = feeding ? (Math.sin(t * 8) * 0.5 + 0.5) * 0.3 : 0;
    ctx.fillStyle = hide;
    ctx.beginPath();
    ctx.ellipse(0, -s * 0.02, s * 0.16, s * 0.11, 0, 0, TAU);
    ctx.fill();
    // Snout wedge + jaw.
    ctx.beginPath();
    ctx.moveTo(-s * 0.02, -s * 0.1);
    ctx.quadraticCurveTo(-s * 0.32, -s * 0.1, -s * 0.4, -s * 0.01 + open * s * 0.05);
    ctx.lineTo(-s * 0.02, s * 0.06);
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = "rgba(60,28,10,0.6)";
    ctx.lineWidth = s * 0.02;
    ctx.beginPath();
    ctx.moveTo(-s * 0.36, s * 0.0 + open * s * 0.04);
    ctx.lineTo(-s * 0.06, s * 0.02);
    ctx.stroke();
    // Head-crest feathers swept back.
    ctx.strokeStyle = crest;
    ctx.lineWidth = s * 0.04;
    for (let i = 0; i < 3; i++) {
      ctx.beginPath();
      ctx.moveTo(s * 0.02, -s * 0.1);
      ctx.quadraticCurveTo(s * (0.14 + i * 0.05), -s * (0.2 + i * 0.05), s * (0.24 + i * 0.06), -s * (0.14 + i * 0.06));
      ctx.stroke();
    }
    eye(ctx, -s * 0.04, -s * 0.04, s * 0.04, blink);
    ctx.restore();

    ctx.restore();
  },

  stego(ctx, x, y, s, t, sim) {
    const { flip, g, amp, ph, dip, blink } = animOf(sim, t);
    ctx.save();
    ctx.translate(x, y);
    ctx.scale(flip, 1);

    const hide = vg(ctx, -s * 1.1, 0, "#71a463", "#3e6238");
    const dark = "#32502c";
    const mid = "#4e7a44";
    const sway = Math.sin(t * 1.6 + ph) * s * 0.04;

    const sw = (p) => Math.sin(g + p) * amp * s * 0.16;
    const lf = (p) => Math.max(0, Math.sin(g + p + 1.2)) * amp * s * 0.08;

    // Far legs (diagonal gait).
    leg(ctx, -s * 0.38, -s * 0.4, s * 0.13, dark, sw(Math.PI), lf(Math.PI));
    leg(ctx, s * 0.42, -s * 0.42, s * 0.14, dark, sw(0.6), lf(0.6));

    // Point on the arched spine, u 0 (head) .. 1 (tail).
    const arch = (u) => [
      -s * 0.72 + u * s * 1.44,
      -s * (0.55 + Math.sin(u * Math.PI) * 0.45),
    ];

    // Back row of plates (darker, offset).
    ctx.fillStyle = "#9c5a28";
    for (let i = 0; i < 4; i++) {
      const [px, py] = arch(0.2 + i * 0.2);
      plateShape(ctx, px + s * 0.1, py + s * 0.06, s * 0.16);
    }

    // Arched body.
    ctx.fillStyle = hide;
    ctx.beginPath();
    ctx.moveTo(-s * 0.78, -s * 0.32);
    ctx.quadraticCurveTo(-s * 0.5, -s * 0.85, 0, -s * 1.0);
    ctx.quadraticCurveTo(s * 0.55, -s * 0.85, s * 0.8, -s * 0.35);
    ctx.quadraticCurveTo(s * 0.45, -s * 0.1, 0, -s * 0.12);
    ctx.quadraticCurveTo(-s * 0.5, -s * 0.1, -s * 0.78, -s * 0.32);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = "#bcd4a2";
    ctx.beginPath();
    ctx.ellipse(-s * 0.02, -s * 0.26, s * 0.5, s * 0.14, 0, 0, TAU);
    ctx.fill();

    // Front row of plates — the classic rusty kites.
    const plate = vg(ctx, -s * 1.5, -s * 0.5, "#d08848", "#9c5a28");
    ctx.fillStyle = plate;
    for (let i = 0; i < 5; i++) {
      const [px, py] = arch(0.1 + i * 0.2);
      plateShape(ctx, px, py + s * 0.04, s * 0.2);
    }

    // Near legs.
    leg(ctx, -s * 0.34, -s * 0.36, s * 0.13, mid, sw(0), lf(0));
    leg(ctx, s * 0.46, -s * 0.38, s * 0.14, mid, sw(Math.PI + 0.6), lf(Math.PI + 0.6));

    // Tail with the thagomizer spikes.
    ctx.strokeStyle = hide;
    ctx.lineWidth = s * 0.16;
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.moveTo(s * 0.72, -s * 0.4);
    ctx.quadraticCurveTo(s * 1.05, -s * 0.32, s * 1.3, -s * 0.18 + sway);
    ctx.stroke();
    ctx.strokeStyle = "#efe8d2";
    ctx.lineWidth = s * 0.05;
    for (const [dx2, dy2] of [[-0.02, -0.28], [0.12, -0.24]]) {
      ctx.beginPath();
      ctx.moveTo(s * 1.24, -s * 0.2 + sway);
      ctx.lineTo(s * (1.24 + dx2), -s * 0.2 + sway + s * dy2);
      ctx.stroke();
    }

    // Little head, low to the ground (drops further when grazing).
    const hx = -s * 0.98;
    const hy = -s * (0.3 - dip * 0.2);
    ctx.strokeStyle = hide;
    ctx.lineWidth = s * 0.14;
    ctx.beginPath();
    ctx.moveTo(-s * 0.7, -s * 0.35);
    ctx.quadraticCurveTo(-s * 0.85, -s * 0.35, hx + s * 0.05, hy);
    ctx.stroke();
    ctx.fillStyle = hide;
    ctx.beginPath();
    ctx.ellipse(hx, hy, s * 0.13, s * 0.09, -0.1, 0, TAU);
    ctx.fill();
    ctx.fillStyle = dark;
    ctx.beginPath();
    ctx.moveTo(hx - s * 0.1, hy - s * 0.03);
    ctx.lineTo(hx - s * 0.2, hy + s * 0.02);
    ctx.lineTo(hx - s * 0.08, hy + s * 0.06);
    ctx.closePath();
    ctx.fill();
    eye(ctx, hx - s * 0.02, hy - s * 0.02, s * 0.032, blink);

    ctx.restore();
  },

  trike(ctx, x, y, s, t, sim) {
    const { flip, g, amp, ph, dip, blink } = animOf(sim, t);
    ctx.save();
    ctx.translate(x, y);
    ctx.scale(flip, 1);

    const hide = vg(ctx, -s * 1.2, 0, "#94a06a", "#59653c");
    const dark = "#495430";
    const mid = "#6d7a48";
    const horn = "#efe8d2";

    const sw = (p) => Math.sin(g + p) * amp * s * 0.15;
    const lf = (p) => Math.max(0, Math.sin(g + p + 1.2)) * amp * s * 0.07;

    // Far legs.
    leg(ctx, -s * 0.32, -s * 0.5, s * 0.15, dark, sw(Math.PI), lf(Math.PI));
    leg(ctx, s * 0.42, -s * 0.5, s * 0.16, dark, sw(0.6), lf(0.6));

    // Stubby tail.
    const sway = Math.sin(t * 1.7 + ph) * s * 0.04;
    ctx.strokeStyle = hide;
    ctx.lineWidth = s * 0.18;
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.moveTo(s * 0.6, -s * 0.6);
    ctx.quadraticCurveTo(s * 0.95, -s * 0.5, s * 1.12, -s * 0.28 + sway);
    ctx.stroke();

    // Barrel body.
    ctx.fillStyle = hide;
    ctx.beginPath();
    ctx.ellipse(s * 0.08, -s * 0.62, s * 0.62, s * 0.4, -0.05, 0, TAU);
    ctx.fill();
    ctx.fillStyle = "#c9d1a2";
    ctx.beginPath();
    ctx.ellipse(s * 0.05, -s * 0.42, s * 0.44, s * 0.18, -0.04, 0, TAU);
    ctx.fill();
    // Hide speckles.
    ctx.fillStyle = "rgba(52,62,30,0.4)";
    for (const [px2, py2] of [[0.35, -0.8], [0.1, -0.88], [-0.15, -0.78], [0.45, -0.62]]) {
      ctx.beginPath();
      ctx.arc(s * px2, s * py2, s * 0.035, 0, TAU);
      ctx.fill();
    }

    // Near legs — sturdy columns.
    leg(ctx, -s * 0.28, -s * 0.46, s * 0.15, mid, sw(0), lf(0));
    leg(ctx, s * 0.48, -s * 0.46, s * 0.16, mid, sw(Math.PI + 0.6), lf(Math.PI + 0.6));

    // The great frill — a scalloped shield behind the head.
    const fx = -s * 0.5;
    const fy = -s * 0.92;
    ctx.fillStyle = vg(ctx, fy - s * 0.45, fy + s * 0.45, "#aab578", "#7c8752");
    ctx.beginPath();
    ctx.arc(fx, fy, s * 0.42, 0, TAU);
    ctx.fill();
    // Scalloped rim bumps.
    for (let i = 0; i < 7; i++) {
      const a = Math.PI * 0.55 + (i / 6) * Math.PI * 1.1;
      ctx.beginPath();
      ctx.arc(fx + Math.cos(a) * s * 0.42, fy + Math.sin(a) * s * 0.42, s * 0.06, 0, TAU);
      ctx.fill();
    }
    ctx.strokeStyle = dark;
    ctx.lineWidth = s * 0.035;
    ctx.beginPath();
    ctx.arc(fx, fy, s * 0.33, 0, TAU);
    ctx.stroke();
    // Frill spots.
    ctx.fillStyle = "rgba(60,70,34,0.55)";
    for (let i = 0; i < 5; i++) {
      const a = Math.PI * 0.6 + (i / 4) * Math.PI;
      ctx.beginPath();
      ctx.arc(fx + Math.cos(a) * s * 0.24, fy + Math.sin(a) * s * 0.24, s * 0.035, 0, TAU);
      ctx.fill();
    }

    // Head — beaked face in front of the frill, dips to graze.
    ctx.save();
    ctx.translate(-s * 0.76, -s * (0.66 - dip * 0.3));
    ctx.rotate(-dip * 0.4);
    ctx.fillStyle = hide;
    ctx.beginPath();
    ctx.moveTo(s * 0.14, -s * 0.22);
    ctx.quadraticCurveTo(-s * 0.2, -s * 0.24, -s * 0.3, -s * 0.02);
    ctx.quadraticCurveTo(-s * 0.2, s * 0.14, s * 0.12, s * 0.14);
    ctx.closePath();
    ctx.fill();
    // Beak.
    ctx.fillStyle = "#c9b88a";
    ctx.beginPath();
    ctx.moveTo(-s * 0.24, -s * 0.06);
    ctx.quadraticCurveTo(-s * 0.42, -s * 0.04, -s * 0.4, s * 0.08);
    ctx.lineTo(-s * 0.18, s * 0.1);
    ctx.closePath();
    ctx.fill();
    // Nose horn.
    ctx.fillStyle = horn;
    ctx.beginPath();
    ctx.moveTo(-s * 0.26, -s * 0.08);
    ctx.quadraticCurveTo(-s * 0.3, -s * 0.26, -s * 0.22, -s * 0.3);
    ctx.lineTo(-s * 0.16, -s * 0.1);
    ctx.closePath();
    ctx.fill();
    // Twin brow horns sweeping forward.
    ctx.strokeStyle = horn;
    ctx.lineCap = "round";
    for (const [oy2, lw] of [[-0.02, 0.07], [0.05, 0.06]]) {
      ctx.lineWidth = s * lw;
      ctx.beginPath();
      ctx.moveTo(s * 0.06, -s * (0.16 - oy2));
      ctx.quadraticCurveTo(-s * 0.18, -s * (0.36 - oy2), -s * 0.36, -s * (0.44 - oy2));
      ctx.stroke();
    }
    eye(ctx, -s * 0.06, -s * 0.04, s * 0.04, blink);
    ctx.restore();

    ctx.restore();
  },

  bronto(ctx, x, y, s, t, sim) {
    const { flip, g, amp, ph, dip, blink } = animOf(sim, t);
    ctx.save();
    ctx.translate(x, y);
    ctx.scale(flip, 1);

    const hide = vg(ctx, -s * 2.5, 0, "#8fa3c0", "#54657f");
    const dark = "#46536a";
    const midc = "#66779a";

    const sw = (p) => Math.sin(g + p) * amp * s * 0.14;
    const lf = (p) => Math.max(0, Math.sin(g + p + 1.2)) * amp * s * 0.06;

    // Far legs — great columns.
    leg(ctx, -s * 0.42, -s * 0.6, s * 0.17, dark, sw(Math.PI), lf(Math.PI));
    leg(ctx, s * 0.46, -s * 0.6, s * 0.18, dark, sw(0.6), lf(0.6));

    // Whip tail.
    const sway = Math.sin(t * 1.1 + ph) * s * 0.1;
    ctx.strokeStyle = hide;
    ctx.lineCap = "round";
    ctx.lineWidth = s * 0.2;
    ctx.beginPath();
    ctx.moveTo(s * 0.6, -s * 0.85);
    ctx.quadraticCurveTo(s * 1.25, -s * 0.7, s * 1.7, -s * 0.28 + sway);
    ctx.stroke();
    ctx.lineWidth = s * 0.08;
    ctx.beginPath();
    ctx.moveTo(s * 1.66, -s * 0.3 + sway);
    ctx.quadraticCurveTo(s * 1.85, -s * 0.22 + sway, s * 1.95, -s * 0.3 + sway * 1.4);
    ctx.stroke();

    // Mountainous body.
    ctx.fillStyle = hide;
    ctx.beginPath();
    ctx.ellipse(s * 0.05, -s * 0.85, s * 0.72, s * 0.48, -0.06, 0, TAU);
    ctx.fill();
    ctx.fillStyle = "#cdd6e2";
    ctx.beginPath();
    ctx.ellipse(s * 0.02, -s * 0.58, s * 0.5, s * 0.2, -0.05, 0, TAU);
    ctx.fill();

    // Near legs.
    leg(ctx, -s * 0.38, -s * 0.55, s * 0.17, midc, sw(0), lf(0));
    leg(ctx, s * 0.5, -s * 0.55, s * 0.18, midc, sw(Math.PI + 0.6), lf(Math.PI + 0.6));

    // The neck — a slow, swaying crane that sweeps down to drink.
    const wob = Math.sin(t * 0.7 + ph) * s * 0.06;
    const hx = -s * (1.05 + dip * 0.3) + wob;
    const hy = -s * (2.25 - dip * 2.55);
    ctx.strokeStyle = hide;
    ctx.lineWidth = s * 0.26;
    ctx.beginPath();
    ctx.moveTo(-s * 0.3, -s * 1.0);
    ctx.quadraticCurveTo(-s * 0.9, -s * (1.9 - dip * 1.2), hx, hy);
    ctx.stroke();

    // Little head way up there (or down at the pond).
    ctx.save();
    ctx.translate(hx, hy);
    ctx.rotate(-dip * 0.8);
    ctx.fillStyle = hide;
    ctx.beginPath();
    ctx.ellipse(0, 0, s * 0.17, s * 0.12, -0.15, 0, TAU);
    ctx.fill();
    ctx.fillStyle = dark;
    ctx.beginPath();
    ctx.arc(-s * 0.14, s * 0.01, s * 0.02, 0, TAU);
    ctx.fill();
    eye(ctx, -s * 0.05, -s * 0.04, s * 0.038, blink);
    ctx.restore();

    ctx.restore();
  },

  ptero(ctx, x, y, s0, t, sim) {
    const s = s0 * 0.95;
    const { flip, ph, dip, blink } = animOf(sim, t);
    // Every so often it stretches its huge wings — otherwise they stay folded
    // and it stands on its wing-knuckles like the weirdo it is.
    const st = sim ? Math.pow(Math.max(0, Math.sin(t * 0.35 + ph)), 10) : 0;
    ctx.save();
    ctx.translate(x, y);
    ctx.scale(flip, 1);

    const hide = vg(ctx, -s * 1.6, 0, "#cdaa72", "#8f7040");
    const memb = "#a5824e";
    const dark = "#6e552f";
    const crest = "#c05a3a";

    // Far wing — folded tall behind the body, flaring open on a stretch.
    ctx.fillStyle = memb;
    ctx.beginPath();
    ctx.moveTo(s * 0.02, -s * 0.9);
    ctx.quadraticCurveTo(
      s * (0.35 + st * 0.5), -s * (1.35 + st * 0.3),
      s * (0.45 + st * 0.55), -s * (1.2 + st * 0.35)
    );
    ctx.quadraticCurveTo(s * (0.55 + st * 0.3), -s * 0.5, s * 0.4, -s * 0.12);
    ctx.closePath();
    ctx.fill();

    // Body — small and tilted.
    ctx.fillStyle = hide;
    ctx.beginPath();
    ctx.ellipse(0, -s * 0.68, s * 0.28, s * 0.2, -0.5, 0, TAU);
    ctx.fill();

    // Back leg tucked under.
    ctx.strokeStyle = dark;
    ctx.lineWidth = s * 0.06;
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.moveTo(s * 0.08, -s * 0.5);
    ctx.lineTo(s * 0.16, 0);
    ctx.stroke();

    // Near wing — the arm strut it stands on, plus its membrane.
    const kx = -s * (0.28 + st * 0.5);
    const ky = -s * st * 1.0;
    ctx.fillStyle = vg(ctx, -s * 1.2, 0, "#bd975d", "#8f7040");
    ctx.beginPath();
    ctx.moveTo(-s * 0.06, -s * 0.82);
    ctx.lineTo(kx, ky);
    ctx.quadraticCurveTo(s * (0.15 - st * 0.2), -s * (0.35 + st * 0.4), s * 0.35, -s * 0.15);
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = dark;
    ctx.lineWidth = s * 0.07;
    ctx.beginPath();
    ctx.moveTo(-s * 0.06, -s * 0.82);
    ctx.lineTo(kx, ky);
    ctx.stroke();

    // Neck + crested head with that long beak.
    const hx = -s * 0.26;
    const hy = -s * (1.24 - dip * 0.8);
    ctx.strokeStyle = hide;
    ctx.lineWidth = s * 0.11;
    ctx.beginPath();
    ctx.moveTo(-s * 0.06, -s * 0.78);
    ctx.quadraticCurveTo(-s * 0.2, -s * 1.0, hx, hy + s * 0.05);
    ctx.stroke();

    ctx.save();
    ctx.translate(hx, hy);
    ctx.rotate(-dip * 0.6);
    ctx.fillStyle = hide;
    ctx.beginPath();
    ctx.ellipse(0, 0, s * 0.13, s * 0.1, -0.1, 0, TAU);
    ctx.fill();
    // Beak.
    ctx.fillStyle = "#d8b06a";
    ctx.beginPath();
    ctx.moveTo(-s * 0.06, -s * 0.05);
    ctx.lineTo(-s * 0.5, s * 0.04);
    ctx.lineTo(-s * 0.05, s * 0.08);
    ctx.closePath();
    ctx.fill();
    // Swept-back crest.
    ctx.fillStyle = crest;
    ctx.beginPath();
    ctx.moveTo(s * 0.02, -s * 0.08);
    ctx.quadraticCurveTo(s * 0.3, -s * 0.3, s * 0.42, -s * 0.22);
    ctx.quadraticCurveTo(s * 0.24, -s * 0.1, s * 0.08, s * 0.0);
    ctx.closePath();
    ctx.fill();
    eye(ctx, -s * 0.02, -s * 0.03, s * 0.035, blink);
    ctx.restore();

    ctx.restore();
  },

  // ---------------- trophies (achievement rewards) ----------------
  goldegg(ctx, x, y, s, t) {
    // A golden egg on a stone plinth, with a soft pulsing glow.
    ctx.fillStyle = "#5b5048";
    ctx.beginPath();
    ctx.ellipse(x, y - s * 0.06, s * 0.34, s * 0.12, 0, 0, TAU);
    ctx.fill();
    const glow = 0.4 + (Math.sin(t * 2) * 0.5 + 0.5) * 0.4;
    const gg = ctx.createRadialGradient(x, y - s * 0.55, 0, x, y - s * 0.55, s * 0.7);
    gg.addColorStop(0, `rgba(255,220,120,${glow * 0.5})`);
    gg.addColorStop(1, "rgba(255,220,120,0)");
    ctx.fillStyle = gg;
    ctx.beginPath();
    ctx.arc(x, y - s * 0.55, s * 0.7, 0, TAU);
    ctx.fill();
    const eg = ctx.createLinearGradient(x, y - s * 0.95, x, y - s * 0.15);
    eg.addColorStop(0, "#fff3c0");
    eg.addColorStop(0.5, "#f2c54a");
    eg.addColorStop(1, "#b8841f");
    ctx.fillStyle = eg;
    ctx.beginPath();
    ctx.ellipse(x, y - s * 0.5, s * 0.26, s * 0.36, 0, 0, TAU);
    ctx.fill();
    ctx.fillStyle = "rgba(255,255,255,0.7)";
    ctx.beginPath();
    ctx.ellipse(x - s * 0.09, y - s * 0.62, s * 0.06, s * 0.1, -0.4, 0, TAU);
    ctx.fill();
  },
  skulltotem(ctx, x, y, s) {
    // A bleached skull mounted on a wooden stake.
    ctx.strokeStyle = "#6b4a2a";
    ctx.lineWidth = s * 0.12;
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(x, y - s * 0.6);
    ctx.stroke();
    ctx.fillStyle = "#ece4d2";
    ctx.beginPath();
    ctx.arc(x, y - s * 0.78, s * 0.22, 0, TAU);
    ctx.fill();
    ctx.beginPath();
    ctx.moveTo(x - s * 0.14, y - s * 0.66);
    ctx.lineTo(x + s * 0.14, y - s * 0.66);
    ctx.lineTo(x, y - s * 0.5);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = "#2a221c";
    ctx.beginPath();
    ctx.arc(x - s * 0.09, y - s * 0.8, s * 0.06, 0, TAU);
    ctx.arc(x + s * 0.09, y - s * 0.8, s * 0.06, 0, TAU);
    ctx.fill();
    ctx.strokeStyle = "#2a221c";
    ctx.lineWidth = s * 0.02;
    ctx.beginPath();
    ctx.moveTo(x - s * 0.06, y - s * 0.6);
    ctx.lineTo(x + s * 0.06, y - s * 0.6);
    ctx.stroke();
  },
  lavapit(ctx, x, y, s, t) {
    // A molten pool ringed with dark rock, glowing and bubbling.
    ctx.fillStyle = "#2a1a14";
    ctx.beginPath();
    ctx.ellipse(x, y - s * 0.05, s * 0.5, s * 0.22, 0, 0, TAU);
    ctx.fill();
    const pulse = 0.7 + (Math.sin(t * 3) * 0.5 + 0.5) * 0.3;
    const lg = ctx.createRadialGradient(x, y - s * 0.07, 0, x, y - s * 0.07, s * 0.4);
    lg.addColorStop(0, `rgba(255,210,90,${pulse})`);
    lg.addColorStop(0.5, "rgba(240,90,30,0.95)");
    lg.addColorStop(1, "rgba(140,30,10,0.9)");
    ctx.fillStyle = lg;
    ctx.beginPath();
    ctx.ellipse(x, y - s * 0.07, s * 0.38, s * 0.15, 0, 0, TAU);
    ctx.fill();
    ctx.fillStyle = `rgba(255,240,180,${pulse})`;
    for (let i = 0; i < 3; i++) {
      const bx = x + Math.sin(t * 2 + i * 2) * s * 0.2;
      const by = y - s * 0.07 + Math.cos(t * 1.6 + i) * s * 0.05;
      ctx.beginPath();
      ctx.arc(bx, by, s * 0.03, 0, TAU);
      ctx.fill();
    }
  },
  ambertree(ctx, x, y, s) {
    // A stump cradling a translucent amber bead with a trapped bug.
    ctx.fillStyle = "#5e4426";
    ctx.fillRect(x - s * 0.1, y - s * 0.5, s * 0.2, s * 0.5);
    ctx.fillStyle = "#6f5230";
    ctx.beginPath();
    ctx.ellipse(x, y - s * 0.5, s * 0.18, s * 0.07, 0, 0, TAU);
    ctx.fill();
    const ag = ctx.createRadialGradient(x - s * 0.06, y - s * 0.78, 0, x, y - s * 0.72, s * 0.32);
    ag.addColorStop(0, "rgba(255,200,90,0.95)");
    ag.addColorStop(1, "rgba(200,120,20,0.85)");
    ctx.fillStyle = ag;
    ctx.beginPath();
    ctx.ellipse(x, y - s * 0.72, s * 0.24, s * 0.3, 0, 0, TAU);
    ctx.fill();
    ctx.fillStyle = "#3a2410";
    ctx.beginPath();
    ctx.ellipse(x, y - s * 0.72, s * 0.04, s * 0.06, 0.5, 0, TAU);
    ctx.fill();
    ctx.strokeStyle = "#3a2410";
    ctx.lineWidth = s * 0.012;
    for (let i = 0; i < 3; i++) {
      ctx.beginPath();
      ctx.moveTo(x, y - s * 0.72);
      ctx.lineTo(x + Math.cos(i * 2.1) * s * 0.1, y - s * 0.72 + Math.sin(i * 2.1) * s * 0.1);
      ctx.stroke();
    }
    ctx.fillStyle = "rgba(255,255,255,0.5)";
    ctx.beginPath();
    ctx.ellipse(x - s * 0.09, y - s * 0.86, s * 0.05, s * 0.08, -0.4, 0, TAU);
    ctx.fill();
  },
  meteorite(ctx, x, y, s, t) {
    // A charred cratered space rock still smouldering.
    ctx.fillStyle = "#3a3530";
    ctx.beginPath();
    ctx.moveTo(x - s * 0.42, y);
    ctx.lineTo(x - s * 0.46, y - s * 0.34);
    ctx.lineTo(x - s * 0.16, y - s * 0.56);
    ctx.lineTo(x + s * 0.28, y - s * 0.5);
    ctx.lineTo(x + s * 0.46, y - s * 0.22);
    ctx.lineTo(x + s * 0.4, y);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = "#23201d";
    for (const [cx, cy, cr] of [[-0.1, -0.3, 0.1], [0.18, -0.18, 0.07], [-0.22, -0.12, 0.06]]) {
      ctx.beginPath();
      ctx.arc(x + cx * s, y + cy * s, cr * s, 0, TAU);
      ctx.fill();
    }
    const glow = 0.5 + (Math.sin(t * 4) * 0.5 + 0.5) * 0.5;
    ctx.strokeStyle = `rgba(255,120,40,${glow})`;
    ctx.lineWidth = s * 0.03;
    ctx.beginPath();
    ctx.moveTo(x - s * 0.2, y - s * 0.5);
    ctx.lineTo(x + s * 0.05, y - s * 0.36);
    ctx.lineTo(x + s * 0.26, y - s * 0.42);
    ctx.stroke();
  },
  bonearch(ctx, x, y, s) {
    // Two great curved tusks meeting in an archway.
    ctx.strokeStyle = "#ece4d2";
    ctx.lineWidth = s * 0.14;
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.moveTo(x - s * 0.42, y);
    ctx.quadraticCurveTo(x - s * 0.5, y - s * 0.9, x, y - s * 1.0);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(x + s * 0.42, y);
    ctx.quadraticCurveTo(x + s * 0.5, y - s * 0.9, x, y - s * 1.0);
    ctx.stroke();
    ctx.fillStyle = "#d8cdb6";
    ctx.beginPath();
    ctx.arc(x, y - s * 1.0, s * 0.1, 0, TAU);
    ctx.fill();
    ctx.strokeStyle = "rgba(120,100,70,0.4)";
    ctx.lineWidth = s * 0.02;
    ctx.beginPath();
    ctx.moveTo(x - s * 0.36, y - s * 0.2);
    ctx.lineTo(x - s * 0.3, y - s * 0.5);
    ctx.stroke();
  },
  comboshrine(ctx, x, y, s, t) {
    // A stone obelisk crowned with a pulsing energy gem.
    ctx.fillStyle = "#6b6258";
    ctx.beginPath();
    ctx.moveTo(x - s * 0.18, y);
    ctx.lineTo(x - s * 0.12, y - s * 0.8);
    ctx.lineTo(x + s * 0.12, y - s * 0.8);
    ctx.lineTo(x + s * 0.18, y);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = "rgba(0,0,0,0.2)";
    ctx.beginPath();
    ctx.moveTo(x + s * 0.04, y);
    ctx.lineTo(x + s * 0.08, y - s * 0.8);
    ctx.lineTo(x + s * 0.12, y - s * 0.8);
    ctx.lineTo(x + s * 0.18, y);
    ctx.closePath();
    ctx.fill();
    const pulse = 0.5 + (Math.sin(t * 5) * 0.5 + 0.5) * 0.5;
    const gg = ctx.createRadialGradient(x, y - s * 0.95, 0, x, y - s * 0.95, s * 0.4);
    gg.addColorStop(0, `rgba(255,170,90,${pulse})`);
    gg.addColorStop(1, "rgba(255,120,40,0)");
    ctx.fillStyle = gg;
    ctx.beginPath();
    ctx.arc(x, y - s * 0.95, s * 0.4, 0, TAU);
    ctx.fill();
    ctx.fillStyle = "#ffb347";
    ctx.beginPath();
    ctx.moveTo(x, y - s * 1.12);
    ctx.lineTo(x - s * 0.11, y - s * 0.95);
    ctx.lineTo(x, y - s * 0.82);
    ctx.lineTo(x + s * 0.11, y - s * 0.95);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = `rgba(255,245,200,${pulse})`;
    ctx.beginPath();
    ctx.arc(x - s * 0.03, y - s * 0.98, s * 0.03, 0, TAU);
    ctx.fill();
  },
};
