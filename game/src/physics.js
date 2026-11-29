/* Girder Grove — home-made verlet physics engine.
 * Points with mass, distance constraints (beams, ropes, springs),
 * gravity, ground-segment and wall collision, friction and stress.
 * No libraries; plain canvas-2D friendly numbers. */
'use strict';

/* Deterministic RNG (mulberry32) so staged screenshots replay exactly. */
function makeRng(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/* A point mass. prevx/prevy hold the previous position (verlet). */
function makePoint(x, y, opts) {
  opts = opts || {};
  return {
    x: x, y: y, prevx: x, prevy: y,
    mass: opts.mass || 1,
    invMass: opts.pinned ? 0 : 1 / (opts.mass || 1),
    pinned: !!opts.pinned,
    radius: opts.radius || 4,
    kind: opts.kind || 'joint', // joint | wheel | balloon | thruster | cargo | anchor
    friction: opts.friction == null ? 0.35 : opts.friction,
    restitution: opts.restitution || 0,
    data: opts.data || null,
  };
}

/* A distance constraint between two points.
 * type: 'beam' (push+pull, can snap), 'rope' (pull only),
 *       'spring' (elastic, never snaps), 'strut' (rigid box edge). */
function makeConstraint(a, b, opts) {
  opts = opts || {};
  const dx = b.x - a.x, dy = b.y - a.y;
  const rest = opts.rest != null ? opts.rest : Math.hypot(dx, dy);
  return {
    a: a, b: b, rest: rest,
    type: opts.type || 'beam',
    stiffness: opts.stiffness == null ? 1 : opts.stiffness,
    breakAt: opts.breakAt != null ? opts.breakAt : 0.16, // strain that snaps it (0 = unbreakable)
    material: opts.material || 'wood', // wood | iron | rope | spring
    stress: 0,   // 0..1 current strain, for the stress colours
    broken: false,
    id: opts.id || 0,
  };
}

function World(opts) {
  opts = opts || {};
  this.points = [];
  this.constraints = [];
  this.gravity = opts.gravity != null ? opts.gravity : 1400; // px / s^2
  this.gravityDir = 1; // 1 = down, -1 = up (G key flips it)
  this.wind = 0;       // px / s^2 sideways push, decays over time
  this.windTarget = 0;
  this.airDrag = 0.999;
  this.iterations = opts.iterations || 10;
  this.time = 0;
  this.rng = makeRng(opts.seed || 1);
  // Ground is a list of segments {x1,y1,x2,y2}. Points collide with them.
  this.ground = opts.ground || [{ x1: -200, y1: 640, x2: 1500, y2: 640 }];
  this.bounds = { left: 0, right: 1280, top: -400, bottom: 720 };
}

World.prototype.addPoint = function (p) { this.points.push(p); return p; };
World.prototype.addConstraint = function (c) { this.constraints.push(c); return c; };

World.prototype.removePoint = function (p) {
  const i = this.points.indexOf(p);
  if (i >= 0) this.points.splice(i, 1);
  for (let j = this.constraints.length - 1; j >= 0; j--) {
    if (this.constraints[j].a === p || this.constraints[j].b === p) {
      this.constraints.splice(j, 1);
    }
  }
};

World.prototype.removeConstraint = function (c) {
  const i = this.constraints.indexOf(c);
  if (i >= 0) this.constraints.splice(i, 1);
};

/* One fixed step. dt is seconds (we call it at 1/60 with substeps). */
World.prototype.step = function (dt) {
  this.time += dt;
  // Wind eases toward its target, then decays back to calm.
  this.wind += (this.windTarget - this.wind) * Math.min(1, dt * 2);
  this.windTarget *= Math.pow(0.35, dt);
  for (let i = 0; i < this.points.length; i++) this.points[i].grounded = false;
  const sub = 3;
  const h = dt / sub;
  for (let s = 0; s < sub; s++) {
    this.integrate(h);
    for (let it = 0; it < this.iterations; it++) this.solveConstraints();
    this.collide();
  }
  this.updateStress();
};

World.prototype.integrate = function (dt) {
  const g = this.gravity * this.gravityDir;
  const w = this.wind;
  for (let i = 0; i < this.points.length; i++) {
    const p = this.points[i];
    if (p.invMass === 0) continue;
    const vx = (p.x - p.prevx) * this.airDrag;
    const vy = (p.y - p.prevy) * this.airDrag;
    p.prevx = p.x; p.prevy = p.y;
    let ax = w * 0.25;
    let ay = g;
    if (p.kind === 'balloon') ay -= 1650; // balloons pull up hard
    if (p.kind === 'thruster' && p.data && p.data.on) {
      ax += Math.cos(p.data.angle) * 2400;
      ay += Math.sin(p.data.angle) * 2400;
    }
    p.x += vx + ax * dt * dt;
    p.y += vy + ay * dt * dt;
  }
};

World.prototype.solveConstraints = function () {
  const cs = this.constraints;
  for (let i = 0; i < cs.length; i++) {
    const c = cs[i];
    if (c.broken) continue;
    const a = c.a, b = c.b;
    let dx = b.x - a.x, dy = b.y - a.y;
    let dist = Math.hypot(dx, dy);
    if (dist < 0.0001) continue;
    if (c.type === 'rope' && dist <= c.rest) continue; // rope goes slack
    const diff = (dist - c.rest) / dist;
    const wSum = a.invMass + b.invMass;
    if (wSum === 0) continue;
    // Springs are soft; beams and struts are stiff.
    let k = c.stiffness;
    if (c.type === 'spring') k *= 0.35;
    const f = diff * k;
    const ax = dx * f * (a.invMass / wSum);
    const ay = dy * f * (a.invMass / wSum);
    const bx = dx * f * (b.invMass / wSum);
    const by = dy * f * (b.invMass / wSum);
    a.x += ax; a.y += ay;
    b.x -= bx; b.y -= by;
  }
};

/* Push a point out of a segment (ground or a solid beam).
 * Returns true when a push happened. */
World.prototype.pushOutOfSegment = function (p, x1, y1, x2, y2) {
  const dx = x2 - x1, dy = y2 - y1;
  const len2 = dx * dx + dy * dy;
  let t = len2 === 0 ? 0 : ((p.x - x1) * dx + (p.y - y1) * dy) / len2;
  t = Math.max(0, Math.min(1, t));
  const cx = x1 + dx * t, cy = y1 + dy * t;
  let ox = p.x - cx, oy = p.y - cy;
  let d = Math.hypot(ox, oy);
  const r = p.radius;
  if (d >= r) return false;
  if (d < 0.0001) { ox = 0; oy = -1; d = 1; }
  p.grounded = true; // touching ground or a solid beam: it can drive
  const push = (r - d);
  p.x += (ox / d) * push;
  p.y += (oy / d) * push;
  // Friction: keep the tangential slide (damped), drop the
  // into-surface velocity (or bounce it by the restitution).
  const vx = p.x - p.prevx, vy = p.y - p.prevy;
  const nx = ox / d, ny = oy / d;
  const vn = vx * nx + vy * ny;
  const tx = vx - vn * nx, ty = vy - vn * ny;
  const fr = Math.max(0, 1 - p.friction * 0.22);
  p.prevx = p.x - tx * fr + vn * nx * p.restitution;
  p.prevy = p.y - ty * fr + vn * ny * p.restitution;
  return true;
};

/* Push points out of ground segments, solid beams and the world bounds.
 * Beams are solid, so a cart can roll across a bridge the player built.
 * Point-point (circle) collision runs once per call, after the segments,
 * so wheels and cargo cannot slip through the vertex where two beams meet.
 * Pairs joined by a constraint are skipped: the solver already places them. */
World.prototype.collide = function () {
  const pts = this.points;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    if (p.invMass === 0) continue;
    // Ground segments.
    for (let s = 0; s < this.ground.length; s++) {
      const g = this.ground[s];
      this.pushOutOfSegment(p, g.x1, g.y1, g.x2, g.y2);
    }
    // Solid beams and struts (not ropes or springs, not its own ends).
    for (let k = 0; k < this.constraints.length; k++) {
      const c = this.constraints[k];
      if (c.broken || c.type === 'rope' || c.type === 'spring') continue;
      if (c.a === p || c.b === p) continue;
      this.pushOutOfSegment(p, c.a.x, c.a.y, c.b.x, c.b.y);
    }
    // Side walls and ceiling: stop dead, keeps everything on screen.
    if (p.x < this.bounds.left + p.radius) { p.x = this.bounds.left + p.radius; p.prevx = p.x; }
    if (p.x > this.bounds.right - p.radius) { p.x = this.bounds.right - p.radius; p.prevx = p.x; }
    if (p.y < this.bounds.top) { p.y = this.bounds.top; p.prevy = p.y; }
    if (p.y > this.bounds.bottom + 400) { // fell out of the world: respawn-safe floor
      p.y = this.bounds.bottom + 400;
      p.prevy = p.y;
    }
  }
  // Circle collision between points.
  const linked = new Set();
  for (let k = 0; k < this.constraints.length; k++) {
    const c = this.constraints[k];
    linked.add(this.points.indexOf(c.a) + ':' + this.points.indexOf(c.b));
    linked.add(this.points.indexOf(c.b) + ':' + this.points.indexOf(c.a));
  }
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    if (a.kind === 'anchor') continue; // attach posts are flush with the ground: wheels roll over them
    for (let j = i + 1; j < pts.length; j++) {
      const b = pts[j];
      if (b.kind === 'anchor') continue;
      if (a.invMass === 0 && b.invMass === 0) continue;
      if (linked.has(i + ':' + j)) continue;
      const dx = b.x - a.x, dy = b.y - a.y;
      const rs = a.radius + b.radius;
      const d2 = dx * dx + dy * dy;
      if (d2 >= rs * rs || d2 < 0.0001) continue;
      const d = Math.sqrt(d2);
      const overlap = (rs - d) / d;
      const wSum = a.invMass + b.invMass;
      if (wSum === 0) continue;
      const fa = overlap * (a.invMass / wSum);
      const fb = overlap * (b.invMass / wSum);
      a.x -= dx * fa; a.y -= dy * fa;
      b.x += dx * fb; b.y += dy * fb;
    }
  }
};

/* Measure strain per constraint; snap beams past their limit.
 * Returns the list of constraints that snapped this step. */
World.prototype.updateStress = function () {
  const snapped = [];
  for (let i = 0; i < this.constraints.length; i++) {
    const c = this.constraints[i];
    if (c.broken) { c.stress = 0; continue; }
    const dx = c.b.x - c.a.x, dy = c.b.y - c.a.y;
    const dist = Math.hypot(dx, dy);
    const strain = Math.abs(dist - c.rest) / c.rest;
    c.stress = Math.min(1, strain / (c.breakAt || 0.16));
    if (c.breakAt > 0 && strain > c.breakAt) {
      c.broken = true;
      snapped.push(c);
    }
  }
  return snapped;
};

/* Nearest point / constraint to (x, y) within maxDist, for erase + snapping. */
World.prototype.nearestPoint = function (x, y, maxDist) {
  // Pinned anchors count: they are the posts the player builds from.
  let best = null, bestD = maxDist;
  for (let i = 0; i < this.points.length; i++) {
    const p = this.points[i];
    const d = Math.hypot(p.x - x, p.y - y);
    if (d < bestD) { bestD = d; best = p; }
  }
  return best;
};
World.prototype.nearestConstraint = function (x, y, maxDist) {
  let best = null, bestD = maxDist;
  for (let i = 0; i < this.constraints.length; i++) {
    const c = this.constraints[i];
    if (c.broken) continue;
    const mx = (c.a.x + c.b.x) / 2, my = (c.a.y + c.b.y) / 2;
    const d = Math.hypot(mx - x, my - y);
    if (d < bestD) { bestD = d; best = c; }
  }
  return best;
};

/* A heavy iron ball: one fat point that smashes structures. */
World.prototype.spawnIronBall = function (x, y) {
  const p = makePoint(x, y, { mass: 14, radius: 22, kind: 'ball', friction: 0.25 });
  this.addPoint(p);
  return p;
};

/* A small explosive push centred at (x, y): flings nearby points away. */
World.prototype.explode = function (x, y, power) {
  for (let i = 0; i < this.points.length; i++) {
    const p = this.points[i];
    if (p.invMass === 0) continue;
    const dx = p.x - x, dy = p.y - y;
    const d = Math.hypot(dx, dy);
    if (d < 260 && d > 1) {
      const f = power * (1 - d / 260);
      p.prevx -= (dx / d) * f * 0.016;
      p.prevy -= (dy / d) * f * 0.016;
    }
  }
};
