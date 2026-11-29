/* Girder Grove — game logic, input, rendering and staging.
 * Builds on the verlet engine (physics.js), the synth (audio.js)
 * and the stage data (levels.js). Original code, written from scratch. */
'use strict';

(function () {
  const W = 1280, H = 720, GROUND_Y = 640;
  const DT = 1 / 60;

  const COSTS = { wood: 10, iron: 25, rope: 5, spring: 12, wheel: 20, balloon: 15, thruster: 30 };
  const TOOL_KEYS = { '1': 'wood', '2': 'iron', '3': 'rope', '4': 'spring', '5': 'wheel', '6': 'balloon', '7': 'thruster', '8': 'erase' };
  const BEAM_MAX = 220;   // longest single beam the player may draw
  const BREAK_WOOD = 0.16, BREAK_IRON = 0.07, BREAK_ROPE = 0.35;

  const canvas = document.getElementById('game');
  const ctx = canvas.getContext('2d');

  const params = new URLSearchParams(location.search);
  const shotMode = params.get('shot') || null;
  const seed = parseInt(params.get('seed') || '1', 10) || 1;

  const G = {
    mode: 'title', // title | build | running | paused | over | clear
    stageIndex: 0,
    stage: null,
    sandbox: false,
    world: null,
    cargo: [],      // cargo box points
    wheels: [],     // cart wheel points (driven)
    tool: 'wood',
    budgetLeft: 0,
    spent: 0,
    score: 0,
    totalScore: 0,
    simTime: 0,
    holdTimer: 0,
    quakeDone: false,
    quakeTime: 0,
    particles: [],
    shake: 0,
    mouse: { x: 0, y: 0, down: false },
    drag: null,     // {x0,y0, tool}
    frozen: false,  // shot staging: render without stepping
    time: 0,
    windGusts: [],
    clouds: [],
    trees: [],
    flowers: [],
    won: false,
    lost: false,
    lastSnapSound: 0,
  };

  /* ---------- DOM helpers ---------- */
  function $(id) { return document.getElementById(id); }
  function show(el) { el.classList.remove('hidden'); }
  function hide(el) { el.classList.add('hidden'); }
  function showOnly(id) {
    ['title-screen', 'pause-screen', 'clear-screen', 'over-screen'].forEach(function (n) {
      hide($(n));
    });
    if (id) show($(id));
  }
  let toastTimer = null;
  function toast(text, ms) {
    const t = $('toast');
    t.textContent = text;
    show(t);
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { hide(t); }, ms || 2600);
  }

  /* ---------- World building ---------- */
  function scatter(rng) {
    G.clouds = [];
    for (let i = 0; i < 7; i++) {
      G.clouds.push({ x: rng() * W, y: 40 + rng() * 130, s: 0.6 + rng() * 0.9, v: 4 + rng() * 7 });
    }
    G.trees = [];
    const spots = [60, 130, 1150, 1220, 90, 1190];
    for (let i = 0; i < spots.length; i++) {
      G.trees.push({ x: spots[i] + (rng() - 0.5) * 40, h: 70 + rng() * 60, lean: (rng() - 0.5) * 0.2 });
    }
    G.flowers = [];
    for (let i = 0; i < 26; i++) {
      G.flowers.push({ x: rng() * W, y: GROUND_Y + 8 + rng() * 60, c: ['#ff8fb0', '#ffd94d', '#c9a0ff', '#ffffff'][i % 4] });
    }
  }

  function loadStage(index, sandbox) {
    G.sandbox = !!sandbox;
    G.stageIndex = index;
    G.stage = sandbox ? LEVELS.SANDBOX : LEVELS.STAGES[index];
    const st = G.stage;
    const ground = st.ground.slice();
    if (st.platform) ground.push({ x1: st.platform.x1, y1: st.platform.y1, x2: st.platform.x2, y2: st.platform.y2 });
    G.world = new World({ gravity: 1400, seed: seed, ground: ground });
    G.cargo = [];
    G.wheels = [];
    G.particles = [];
    G.windGusts = [];
    G.spent = 0;
    G.budgetLeft = st.budget;
    G.score = 0;
    G.simTime = 0;
    G.holdTimer = 0;
    G.quakeDone = false;
    G.quakeTime = 0;
    G.shake = 0;
    G.won = false;
    G.lost = false;
    G.frozen = false;
    scatter(G.world.rng);
    // Anchors: pinned posts the player can build from.
    st.anchors.forEach(function (a) {
      const p = makePoint(a.x, a.y, { pinned: true, radius: 7, kind: 'anchor' });
      G.world.addPoint(p);
    });
    if (st.cart) makeCart(st.cart.x, st.cart.y);
    G.mode = 'build';
    showOnly(null);
    show($('hud')); show($('toolbar')); show($('hint'));
    updateHud();
    toast((sandbox ? '⛺ Sandbox — ' : 'Stage ' + (index + 1) + ' · ') + st.name + ': ' + st.goal, 4200);
    setTool('wood');
  }

  /* The cargo cart: a wooden crate on two driven wheels.
   * The wheels hang well clear of the crate's bottom edge so they never
   * squeeze against its struts, and a braced undercarriage keeps them
   * from folding under the crate. */
  function makeCart(x, y) {
    const w = G.world;
    const hw = 24, hh = 20;
    const tl = makePoint(x - hw, y - hh, { mass: 2, radius: 5, kind: 'cargo' });
    const tr = makePoint(x + hw, y - hh, { mass: 2, radius: 5, kind: 'cargo' });
    const br = makePoint(x + hw, y + hh, { mass: 2, radius: 5, kind: 'cargo' });
    const bl = makePoint(x - hw, y + hh, { mass: 2, radius: 5, kind: 'cargo' });
    [tl, tr, br, bl].forEach(function (p) { w.addPoint(p); });
    const edges = [[tl, tr], [tr, br], [br, bl], [bl, tl], [tl, br]];
    edges.forEach(function (e) {
      w.addConstraint(makeConstraint(e[0], e[1], { type: 'strut', stiffness: 1, breakAt: 0 }));
    });
    G.cargo = [tl, tr, br, bl];
    // Wheels under the crate, held by a braced undercarriage.
    const w1 = makePoint(x - 16, y + hh + 26, { mass: 1.5, radius: 13, kind: 'wheel', friction: 0.6 });
    const w2 = makePoint(x + 16, y + hh + 26, { mass: 1.5, radius: 13, kind: 'wheel', friction: 0.6 });
    w.addPoint(w1); w.addPoint(w2);
    const under = [[bl, w1], [br, w2], [w1, w2], [bl, w2], [br, w1]];
    under.forEach(function (e) {
      w.addConstraint(makeConstraint(e[0], e[1], { type: 'beam', stiffness: 1, breakAt: 0, material: 'wood' }));
    });
    G.wheels = [w1, w2];
    // Never spawn a wheel inside the ground: a point below the ground
    // line is pushed further down by collision, so lift the whole cart
    // until the wheels rest just above the ground.
    const groundY = 640;
    const sink = Math.max(w1.y + w1.radius, w2.y + w2.radius) - (groundY - 2);
    if (sink > 0) {
      [tl, tr, br, bl, w1, w2].forEach(function (p) {
        p.y -= sink; p.prevy -= sink;
      });
    }
  }

  function cargoCenter() {
    if (!G.cargo.length) return null;
    let x = 0, y = 0, n = 0;
    G.cargo.forEach(function (p) { x += p.x; y += p.y; n++; });
    return n ? { x: x / n, y: y / n } : null;
  }
  function cargoAlive() {
    const c = cargoCenter();
    return !!c && c.y < 720;
  }
  function highestPointY() {
    let best = Infinity;
    G.world.points.forEach(function (p) {
      if (p.pinned || p.kind === 'anchor') return;
      if (p.y < best) best = p.y;
    });
    return best === Infinity ? null : best;
  }
  // The stage goal checks (levels.js) call these through the game object.
  G.cargoCenter = cargoCenter;
  G.cargoAlive = cargoAlive;
  G.highestPointY = highestPointY;

  /* ---------- Placing parts ---------- */
  function snapPoint(x, y) {
    // Snap to a nearby existing joint/anchor, else to the 10px grid.
    const near = G.world.nearestPoint(x, y, 22);
    if (near) return { x: near.x, y: near.y, point: near };
    return { x: Math.round(x / 10) * 10, y: Math.round(y / 10) * 10, point: null };
  }
  function jointAt(x, y) {
    const s = snapPoint(x, y);
    if (s.point) return s.point;
    const p = makePoint(s.x, s.y, { mass: 1, radius: 4, kind: 'joint' });
    p.player = true;
    G.world.addPoint(p);
    return p;
  }
  function pay(cost) {
    if (G.spent + cost > G.stage.budget) {
      toast('Not enough budget! (' + cost + ' needed, ' + G.budgetLeft + ' left)');
      AudioSys.fail();
      return false;
    }
    G.spent += cost;
    G.budgetLeft = G.stage.budget - G.spent;
    return true;
  }
  function refund(cost) {
    G.spent = Math.max(0, G.spent - cost);
    G.budgetLeft = G.stage.budget - G.spent;
  }

  function placeBeam(x0, y0, x1, y1, tool) {
    const len = Math.hypot(x1 - x0, y1 - y0);
    if (len < 12) return false;
    if (len > BEAM_MAX) {
      toast('Too long — one beam spans at most ' + BEAM_MAX + 'px');
      return false;
    }
    const cost = COSTS[tool];
    if (!pay(cost)) return false;
    const a = jointAt(x0, y0), b = jointAt(x1, y1);
    const type = tool === 'rope' ? 'rope' : (tool === 'spring' ? 'spring' : 'beam');
    const mat = tool === 'rope' ? 'rope' : (tool === 'spring' ? 'spring' : tool);
    const c = makeConstraint(a, b, {
      type: type, material: mat,
      stiffness: tool === 'spring' ? 0.55 : 1,
      breakAt: tool === 'wood' ? BREAK_WOOD : (tool === 'iron' ? BREAK_IRON : (tool === 'rope' ? BREAK_ROPE : 0)),
    });
    c.player = true;
    c.cost = cost;
    G.world.addConstraint(c);
    AudioSys.click();
    return true;
  }

  function placeSingle(x, y, tool) {
    const cost = COSTS[tool];
    if (!pay(cost)) return false;
    const near = G.world.nearestPoint(x, y, 70);
    if (tool === 'wheel') {
      const p = makePoint(x, y, { mass: 1.5, radius: 13, kind: 'wheel', friction: 0.6 });
      p.player = true;
      G.world.addPoint(p);
      if (near) {
        const c = makeConstraint(near, p, { type: 'beam', stiffness: 0.9, breakAt: BREAK_WOOD, material: 'wood' });
        c.player = true; c.cost = 0;
        G.world.addConstraint(c);
      }
      AudioSys.click();
      return true;
    }
    if (tool === 'balloon') {
      const p = makePoint(x, y, { mass: 0.6, radius: 6, kind: 'balloon' });
      p.player = true;
      G.world.addPoint(p);
      if (near) {
        const c = makeConstraint(near, p, { type: 'rope', stiffness: 1, breakAt: BREAK_ROPE, material: 'rope' });
        c.player = true; c.cost = 0;
        G.world.addConstraint(c);
      }
      AudioSys.pop();
      return true;
    }
    if (tool === 'thruster') {
      const ang = near ? Math.atan2(y - near.y, x - near.x) : -Math.PI / 2;
      const p = makePoint(x, y, { mass: 1, radius: 7, kind: 'thruster', data: { on: false, angle: ang } });
      p.player = true;
      G.world.addPoint(p);
      if (near) {
        const c = makeConstraint(near, p, { type: 'beam', stiffness: 1, breakAt: BREAK_IRON, material: 'iron' });
        c.player = true; c.cost = 0;
        G.world.addConstraint(c);
      }
      AudioSys.click();
      return true;
    }
    return false;
  }

  function eraseAt(x, y) {
    const c = G.world.nearestConstraint(x, y, 26);
    if (c && c.player) {
      G.world.removeConstraint(c);
      refund(c.cost || 0);
      AudioSys.click();
      return true;
    }
    const p = G.world.nearestPoint(x, y, 22);
    if (p && p.player && p.kind !== 'cargo') {
      // Refund the constraints that hung off this joint.
      G.world.constraints.slice().forEach(function (cc) {
        if ((cc.a === p || cc.b === p) && cc.player) refund(cc.cost || 0);
      });
      G.world.removePoint(p);
      AudioSys.click();
      return true;
    }
    return false;
  }

  /* ---------- Simulation control ---------- */
  function setTool(t) {
    G.tool = t;
    document.querySelectorAll('.tool').forEach(function (b) {
      b.classList.toggle('active', b.dataset.tool === t);
    });
  }
  function toggleRun() {
    if (G.mode === 'build') {
      G.mode = 'running';
      $('btn-run').textContent = '⏸ Pause';
      $('btn-run').classList.add('primary');
      AudioSys.unlock();
      toast('Simulation running — Space to pause');
    } else if (G.mode === 'running') {
      G.mode = 'build';
      $('btn-run').textContent = '▶ Run';
      $('btn-run').classList.remove('primary');
    }
  }
  function resetStage() {
    loadStage(G.stageIndex, G.sandbox);
  }
  function pauseGame() {
    if (G.mode === 'running' || G.mode === 'build') {
      G.mode = 'paused';
      showOnly('pause-screen');
    }
  }
  function resumeGame() {
    if (G.mode === 'paused') {
      G.mode = 'build';
      showOnly(null);
    }
  }
  function quitToTitle() {
    G.mode = 'title';
    setupTitleScene();
    showOnly('title-screen');
    hide($('hud')); hide($('toolbar')); hide($('hint'));
  }

  function stageScore() {
    const timeBonus = Math.max(0, 600 - Math.floor(G.simTime) * 10);
    const budgetBonus = G.budgetLeft * 5;
    return 1000 + timeBonus + budgetBonus;
  }
  function starCount() {
    const frac = G.spent / G.stage.budget;
    if (frac <= 0.6) return 3;
    if (frac <= 0.85) return 2;
    return 1;
  }
  function winStage() {
    if (G.won || G.lost) return;
    G.won = true;
    G.mode = 'clear';
    const sc = stageScore();
    G.totalScore += sc;
    $('clear-stars').textContent = '★'.repeat(starCount()) + '☆'.repeat(3 - starCount());
    $('clear-text').textContent = G.stage.winText || 'Goal reached!';
    $('clear-score').textContent = 'Score +' + sc + '  ·  Total ' + G.totalScore;
    $('btn-next').textContent = G.sandbox ? 'Keep building ▶' : (G.stageIndex + 1 < LEVELS.STAGES.length ? 'Next stage ▶' : 'Play again ▶');
    showOnly('clear-screen');
    AudioSys.fanfare();
    confetti(120);
  }
  function loseStage(reason) {
    if (G.won || G.lost) return;
    G.lost = true;
    G.mode = 'over';
    $('over-text').textContent = reason || G.stage.loseText || 'It all came down…';
    showOnly('over-screen');
    AudioSys.fail();
  }

  function confetti(n) {
    const rng = G.world.rng;
    for (let i = 0; i < n; i++) {
      G.particles.push({
        x: 300 + rng() * 680, y: -20 - rng() * 120,
        vx: (rng() - 0.5) * 120, vy: 60 + rng() * 140,
        life: 2.5 + rng() * 1.5, max: 4,
        color: ['#ffd94d', '#ff8fb0', '#7fd4ff', '#a8e6a0', '#c9a0ff'][i % 5],
        size: 4 + rng() * 5, shape: 'rect', spin: (rng() - 0.5) * 8,
      });
    }
  }
  function burst(x, y, color, n, speed) {
    for (let i = 0; i < n; i++) {
      const a = G.world.rng() * Math.PI * 2;
      const v = (0.3 + G.world.rng() * 0.7) * (speed || 160);
      G.particles.push({
        x: x, y: y, vx: Math.cos(a) * v, vy: Math.sin(a) * v - 40,
        life: 0.5 + G.world.rng() * 0.7, max: 1.2,
        color: color, size: 2 + G.world.rng() * 4, shape: 'dot',
      });
    }
  }

  /* ---------- Input ---------- */
  function canvasPos(e) {
    const r = canvas.getBoundingClientRect();
    return { x: (e.clientX - r.left) * (W / r.width), y: (e.clientY - r.top) * (H / r.height) };
  }
  canvas.addEventListener('mousedown', function (e) {
    AudioSys.unlock();
    if (G.mode !== 'build' && G.mode !== 'running') return;
    const p = canvasPos(e);
    if (e.button === 2) { eraseAt(p.x, p.y); return; }
    if (G.mode === 'running') return; // build only while paused
    if (G.tool === 'erase') { eraseAt(p.x, p.y); return; }
    if (G.tool === 'wheel' || G.tool === 'balloon' || G.tool === 'thruster') {
      placeSingle(p.x, p.y, G.tool);
      return;
    }
    const s = snapPoint(p.x, p.y);
    G.drag = { x0: s.x, y0: s.y, tool: G.tool };
    G.mouse.down = true;
  });
  canvas.addEventListener('mousemove', function (e) {
    const p = canvasPos(e);
    G.mouse.x = p.x; G.mouse.y = p.y;
  });
  window.addEventListener('mouseup', function (e) {
    if (!G.drag) return;
    const p = canvasPos(e);
    const d = G.drag;
    G.drag = null;
    G.mouse.down = false;
    if (G.mode !== 'build') return;
    const s = snapPoint(p.x, p.y);
    placeBeam(d.x0, d.y0, s.x, s.y, d.tool);
  });
  canvas.addEventListener('contextmenu', function (e) { e.preventDefault(); });

  document.querySelectorAll('.tool').forEach(function (b) {
    b.addEventListener('click', function () { AudioSys.unlock(); setTool(b.dataset.tool); });
  });
  $('btn-run').addEventListener('click', toggleRun);
  $('btn-reset').addEventListener('click', resetStage);
  $('btn-wind').addEventListener('click', function () { blowWind(); });
  $('btn-quake').addEventListener('click', function () { doQuake(); });
  $('btn-ball').addEventListener('click', function () {
    if (G.world) {
      const b = G.world.spawnIronBall(300 + G.world.rng() * 680, 60);
      AudioSys.boom();
      toast('Iron ball dropped!');
    }
  });
  $('btn-sandbox').addEventListener('click', function () { loadStage(0, true); });
  $('btn-menu').addEventListener('click', quitToTitle);
  $('btn-play').addEventListener('click', function () { AudioSys.unlock(); loadStage(0, false); });
  $('btn-free').addEventListener('click', function () { AudioSys.unlock(); loadStage(0, true); });
  $('btn-resume').addEventListener('click', resumeGame);
  $('btn-quit-pause').addEventListener('click', quitToTitle);
  $('btn-next').addEventListener('click', function () {
    if (G.sandbox) { showOnly(null); G.mode = 'build'; G.won = false; return; }
    if (G.stageIndex + 1 < LEVELS.STAGES.length) loadStage(G.stageIndex + 1, false);
    else loadStage(0, false);
  });
  $('btn-replay-clear').addEventListener('click', resetStage);
  $('btn-menu-clear').addEventListener('click', quitToTitle);
  $('btn-retry').addEventListener('click', resetStage);
  $('btn-menu-over').addEventListener('click', quitToTitle);

  window.addEventListener('keydown', function (e) {
    if (e.repeat) return;
    const k = e.key.toLowerCase();
    if (TOOL_KEYS[e.key]) { setTool(TOOL_KEYS[e.key]); return; }
    if (k === ' ') { e.preventDefault(); if (G.mode === 'build' || G.mode === 'running') toggleRun(); }
    else if (k === 'r') { if (G.mode !== 'title') resetStage(); }
    else if (k === 'g') {
      if (G.world) {
        G.world.gravityDir *= -1;
        toast(G.world.gravityDir < 0 ? 'Gravity flipped! Everything floats up!' : 'Gravity restored');
      }
    }
    else if (k === 'w') { blowWind(); }
    else if (k === 'q') { doQuake(); }
    else if (k === 'b') {
      if (G.world) { G.world.spawnIronBall(300 + G.world.rng() * 680, 60); AudioSys.boom(); }
    }
    else if (k === 'p' || k === 'escape') {
      if (G.mode === 'paused') resumeGame();
      else pauseGame();
    }
    else if (k === 'delete' || k === 'backspace') {
      if (G.mode === 'build') eraseAt(G.mouse.x, G.mouse.y);
    }
  });

  function blowWind() {
    if (!G.world) return;
    G.world.windTarget = (G.world.rng() > 0.5 ? 1 : -1) * 700;
    for (let i = 0; i < 14; i++) {
      G.windGusts.push({ x: G.world.rng() * W, y: 60 + G.world.rng() * 500, life: 1.2, dir: Math.sign(G.world.windTarget) });
    }
    AudioSys.whoosh();
    toast('A gust sweeps through the grove!');
  }
  function doQuake() {
    if (!G.world) return;
    G.quakeTime = 2;
    G.shake = 14;
    AudioSys.boom();
    toast('Earthquake!');
  }

  /* ---------- Per-frame update ---------- */
  function stepGame(dt) {
    // In staged screenshot mode the clock is frozen: the same seed must
    // always paint the same picture.
    if (!shotMode) G.time += dt;
    if (G.mode !== 'running' || !G.world) return;
    G.simTime += dt;
    // Thrusters fire while running.
    G.world.points.forEach(function (p) {
      if (p.kind === 'thruster' && p.data) p.data.on = true;
    });
    // Cart wheels drive forward slowly, up to a capped cruising speed
    // (px per fixed step: 1.5 = 90 px/s). Only a wheel touching the
    // ground or a beam can drive: an airborne wheel just spins.
    // The cap keeps the cart from outrunning its own collisions
    // and tunnelling through the deck.
    G.wheels.forEach(function (w) {
      if (!w.grounded) return;
      const vx = w.x - w.prevx;
      if (vx < 1.5) w.prevx -= 0.35;
    });
    // Stage 3 quake, scripted at quakeAt seconds.
    if (G.stage && G.stage.quakeAt && !G.quakeDone && G.simTime > G.stage.quakeAt) {
      G.quakeDone = true;
      doQuake();
    }
    if (G.quakeTime > 0) {
      G.quakeTime -= dt;
      G.shake = Math.max(G.shake, 6);
      G.world.points.forEach(function (p) {
        if (p.invMass === 0) return;
        p.prevx -= (G.world.rng() - 0.5) * 3.2;
      });
    }
    G.world.step(dt);
    const snapped = G.world.updateStress();
    // Sounds + debris for snapped beams.
    snapped.forEach(function (c) {
      const mx = (c.a.x + c.b.x) / 2, my = (c.a.y + c.b.y) / 2;
      burst(mx, my, c.material === 'iron' ? '#9aa2ad' : '#c98f4e', 10, 140);
      if (G.time - G.lastSnapSound > 0.08) { AudioSys.snap(); G.lastSnapSound = G.time; }
      G.shake = Math.max(G.shake, 3);
    });
    // Creak when beams are highly stressed.
    if (G.world.rng() < 0.1) {
      for (let i = 0; i < G.world.constraints.length; i++) {
        if (G.world.constraints[i].stress > 0.75) { AudioSys.creak(); break; }
      }
    }
    // Win / lose checks.
    if (G.stage) {
      if (G.stage.id === 2) {
        const hp = highestPointY();
        if (hp !== null && hp <= G.stage.heightLine) G.holdTimer += dt;
        else G.holdTimer = 0;
      }
      if (G.stage.checkWin(G)) winStage();
      else if (G.mode === 'running' && G.stage.checkLose(G)) loseStage();
    }
    updateParticles(dt);
    G.shake *= Math.pow(0.02, dt);
    if (G.shake < 0.2) G.shake = 0;
  }

  function updateParticles(dt) {
    for (let i = G.particles.length - 1; i >= 0; i--) {
      const p = G.particles[i];
      p.life -= dt;
      if (p.life <= 0) { G.particles.splice(i, 1); continue; }
      p.vy += 300 * dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
    }
    for (let i = G.windGusts.length - 1; i >= 0; i--) {
      const g = G.windGusts[i];
      g.life -= dt;
      g.x += g.dir * 500 * dt;
      if (g.life <= 0) G.windGusts.splice(i, 1);
    }
  }

  /* ---------- Rendering ---------- */
  function stressColor(s) {
    // Green -> yellow -> red as stress rises.
    if (s < 0.4) return null;
    if (s < 0.7) return 'rgba(255, 217, 77, ' + (0.35 + s * 0.4) + ')';
    return 'rgba(255, 70, 50, ' + (0.4 + s * 0.5) + ')';
  }

  function drawBackground() {
    const sky = ctx.createLinearGradient(0, 0, 0, H);
    sky.addColorStop(0, '#6fb3e8');
    sky.addColorStop(0.55, '#a8d4f0');
    sky.addColorStop(1, '#e8f3d8');
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, W, H);
    // Sun.
    ctx.save();
    ctx.translate(1120, 90);
    ctx.fillStyle = '#fff3b0';
    ctx.beginPath(); ctx.arc(0, 0, 44, 0, Math.PI * 2); ctx.fill();
    ctx.strokeStyle = 'rgba(255, 243, 176, 0.7)';
    ctx.lineWidth = 5;
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2 + G.time * 0.05;
      ctx.beginPath();
      ctx.moveTo(Math.cos(a) * 54, Math.sin(a) * 54);
      ctx.lineTo(Math.cos(a) * 72, Math.sin(a) * 72);
      ctx.stroke();
    }
    ctx.restore();
    // Clouds drift slowly.
    ctx.fillStyle = 'rgba(255, 255, 255, 0.9)';
    G.clouds.forEach(function (c) {
      const x = ((c.x + G.time * c.v) % (W + 200)) - 100;
      ctx.beginPath();
      ctx.ellipse(x, c.y, 52 * c.s, 18 * c.s, 0, 0, Math.PI * 2);
      ctx.ellipse(x + 34 * c.s, c.y + 6, 36 * c.s, 14 * c.s, 0, 0, Math.PI * 2);
      ctx.ellipse(x - 36 * c.s, c.y + 7, 32 * c.s, 13 * c.s, 0, 0, Math.PI * 2);
      ctx.fill();
    });
    // Distant hills.
    ctx.fillStyle = '#7fb069';
    ctx.beginPath();
    ctx.moveTo(0, 560);
    for (let x = 0; x <= W; x += 40) ctx.lineTo(x, 560 - Math.sin(x * 0.006) * 55 - Math.sin(x * 0.013 + 2) * 22);
    ctx.lineTo(W, H); ctx.lineTo(0, H); ctx.closePath(); ctx.fill();
    ctx.fillStyle = '#5d9b52';
    ctx.beginPath();
    ctx.moveTo(0, 600);
    for (let x = 0; x <= W; x += 40) ctx.lineTo(x, 600 - Math.sin(x * 0.009 + 5) * 34);
    ctx.lineTo(W, H); ctx.lineTo(0, H); ctx.closePath(); ctx.fill();
    // Trees.
    G.trees.forEach(function (t) {
      ctx.save();
      ctx.translate(t.x, GROUND_Y);
      ctx.rotate(t.lean);
      ctx.fillStyle = '#6b4423';
      ctx.fillRect(-7, -t.h, 14, t.h);
      ctx.fillStyle = '#3f7d33';
      ctx.beginPath(); ctx.arc(0, -t.h - 18, 42, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = '#55a047';
      ctx.beginPath(); ctx.arc(-26, -t.h + 4, 28, 0, Math.PI * 2); ctx.fill();
      ctx.beginPath(); ctx.arc(26, -t.h + 2, 30, 0, Math.PI * 2); ctx.fill();
      ctx.restore();
    });
  }

  function drawGround() {
    const w = G.world;
    if (!w) return;
    // River water in the gaps.
    w.ground.forEach(function (g) {
      ctx.fillStyle = '#8a5a28';
      ctx.fillRect(g.x1, g.y1, g.x2 - g.x1, H - g.y1);
      ctx.fillStyle = '#69a84f';
      ctx.fillRect(g.x1, g.y1, g.x2 - g.x1, 12);
    });
    // Water fills the space between ground segments at the same level.
    for (let i = 0; i + 1 < w.ground.length; i++) {
      const a = w.ground[i], b = w.ground[i + 1];
      if (Math.abs(a.y1 - b.y1) < 2 && a.x2 < b.x1) {
        ctx.fillStyle = '#4a90d9';
        ctx.fillRect(a.x2, a.y1 + 2, b.x1 - a.x2, H - a.y1);
        ctx.fillStyle = 'rgba(255,255,255,0.35)';
        for (let x = a.x2 + 8; x < b.x1 - 8; x += 60) {
          ctx.fillRect(x, a.y1 + 14, 26, 3);
        }
      }
    }
    // Flowers.
    G.flowers.forEach(function (f) {
      ctx.fillStyle = f.c;
      ctx.beginPath(); ctx.arc(f.x, f.y, 3.5, 0, Math.PI * 2); ctx.fill();
    });
    // High platform ledge (stage 4).
    if (G.stage && G.stage.platform) {
      const pf = G.stage.platform;
      ctx.fillStyle = '#8a5a28';
      ctx.fillRect(pf.x1, pf.y1, pf.x2 - pf.x1, 14);
      ctx.fillStyle = '#69a84f';
      ctx.fillRect(pf.x1, pf.y1, pf.x2 - pf.x1, 6);
    }
  }

  function drawFlag() {
    const st = G.stage;
    if (!st || !st.flag) return;
    const f = st.flag;
    const wave = Math.sin(G.time * 4) * 5;
    ctx.strokeStyle = '#5d3a16';
    ctx.lineWidth = 5;
    ctx.beginPath(); ctx.moveTo(f.x, f.y); ctx.lineTo(f.x, f.y - 74); ctx.stroke();
    ctx.fillStyle = '#e63956';
    ctx.beginPath();
    ctx.moveTo(f.x, f.y - 74);
    ctx.lineTo(f.x + 44, f.y - 64 + wave);
    ctx.lineTo(f.x, f.y - 52);
    ctx.closePath(); ctx.fill();
    ctx.fillStyle = '#ffd94d';
    ctx.beginPath(); ctx.arc(f.x, f.y - 74, 5, 0, Math.PI * 2); ctx.fill();
  }

  function drawHeightLine() {
    const st = G.stage;
    if (!st || !st.heightLine) return;
    ctx.save();
    ctx.strokeStyle = '#ffd94d';
    ctx.lineWidth = 3;
    ctx.setLineDash([14, 10]);
    ctx.beginPath(); ctx.moveTo(60, st.heightLine); ctx.lineTo(W - 60, st.heightLine); ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = '#ffd94d';
    ctx.font = 'bold 18px "Trebuchet MS", sans-serif';
    ctx.fillText('★ GOAL LINE ★', 200, st.heightLine - 10);
    ctx.restore();
  }

  function drawConstraints() {
    const w = G.world;
    w.constraints.forEach(function (c) {
      if (c.broken) return;
      const a = c.a, b = c.b;
      if (c.type === 'rope') {
        ctx.strokeStyle = '#d9c48a';
        ctx.lineWidth = 3;
        ctx.setLineDash([7, 5]);
        ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
        ctx.setLineDash([]);
        return;
      }
      if (c.type === 'spring') {
        drawSpring(a.x, a.y, b.x, b.y);
        return;
      }
      // Beam / strut.
      const col = c.material === 'iron' ? '#8b939e' : '#a9743a';
      const dark = c.material === 'iron' ? '#565d66' : '#7a4d1e';
      ctx.strokeStyle = dark;
      ctx.lineWidth = c.material === 'iron' ? 8 : 7;
      ctx.lineCap = 'round';
      ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
      ctx.strokeStyle = col;
      ctx.lineWidth = c.material === 'iron' ? 5 : 4.5;
      ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
      // Stress overlay: green -> yellow -> red.
      const sc = stressColor(c.stress);
      if (sc) {
        ctx.strokeStyle = sc;
        ctx.lineWidth = 5;
        ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
      }
      // Rivets on iron.
      if (c.material === 'iron') {
        ctx.fillStyle = '#3c424c';
        const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
        ctx.beginPath(); ctx.arc(mx, my, 2.5, 0, Math.PI * 2); ctx.fill();
      }
    });
  }

  function drawSpring(x0, y0, x1, y1) {
    const dx = x1 - x0, dy = y1 - y0;
    const len = Math.hypot(dx, dy) || 1;
    const nx = -dy / len, ny = dx / len;
    const coils = 7;
    ctx.strokeStyle = '#2b6cb0';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(x0, y0);
    for (let i = 1; i < coils; i++) {
      const t = i / coils;
      const off = (i % 2 === 0 ? 1 : -1) * 7;
      ctx.lineTo(x0 + dx * t + nx * off, y0 + dy * t + ny * off);
    }
    ctx.lineTo(x1, y1);
    ctx.stroke();
  }

  function drawPoints() {
    const w = G.world;
    // Cargo crate as a filled quad.
    if (G.cargo.length === 4) {
      const p = G.cargo;
      ctx.save();
      ctx.beginPath();
      ctx.moveTo(p[0].x, p[0].y);
      for (let i = 1; i < 4; i++) ctx.lineTo(p[i].x, p[i].y);
      ctx.closePath();
      ctx.fillStyle = '#c98f4e';
      ctx.fill();
      ctx.strokeStyle = '#7a4d1e';
      ctx.lineWidth = 3;
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(p[0].x, p[0].y); ctx.lineTo(p[2].x, p[2].y);
      ctx.moveTo(p[1].x, p[1].y); ctx.lineTo(p[3].x, p[3].y);
      ctx.stroke();
      ctx.fillStyle = '#fff';
      ctx.font = 'bold 11px "Trebuchet MS", sans-serif';
      ctx.textAlign = 'center';
      const c = cargoCenter();
      if (c) ctx.fillText('CARGO', c.x, c.y + 4);
      ctx.restore();
    }
    w.points.forEach(function (p) {
      if (p.kind === 'cargo') return; // drawn as the crate above
      if (p.kind === 'anchor') {
        ctx.fillStyle = '#3c424c';
        ctx.beginPath(); ctx.arc(p.x, p.y, 8, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = '#ffd94d';
        ctx.beginPath(); ctx.arc(p.x, p.y, 3.5, 0, Math.PI * 2); ctx.fill();
        return;
      }
      if (p.kind === 'wheel') {
        ctx.save();
        ctx.translate(p.x, p.y);
        ctx.rotate(p.x * 0.05);
        ctx.fillStyle = '#22252a';
        ctx.beginPath(); ctx.arc(0, 0, p.radius, 0, Math.PI * 2); ctx.fill();
        ctx.strokeStyle = '#9aa2ad';
        ctx.lineWidth = 3;
        ctx.stroke();
        ctx.strokeStyle = '#6e7683';
        ctx.lineWidth = 2;
        for (let i = 0; i < 4; i++) {
          const a = (i / 4) * Math.PI * 2;
          ctx.beginPath(); ctx.moveTo(0, 0);
          ctx.lineTo(Math.cos(a) * p.radius, Math.sin(a) * p.radius); ctx.stroke();
        }
        ctx.restore();
        return;
      }
      if (p.kind === 'balloon') {
        ctx.save();
        ctx.translate(p.x, p.y);
        ctx.fillStyle = '#e63956';
        ctx.beginPath();
        ctx.ellipse(0, -16, 15, 19, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = 'rgba(255,255,255,0.55)';
        ctx.beginPath(); ctx.ellipse(-5, -22, 4, 6, -0.4, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = '#c9184a';
        ctx.beginPath(); ctx.moveTo(-4, 3); ctx.lineTo(4, 3); ctx.lineTo(0, 8); ctx.closePath(); ctx.fill();
        ctx.restore();
        return;
      }
      if (p.kind === 'thruster') {
        ctx.save();
        ctx.translate(p.x, p.y);
        ctx.rotate(p.data ? p.data.angle : -Math.PI / 2);
        ctx.fillStyle = '#565d66';
        ctx.fillRect(-3, -8, 6, 14);
        ctx.fillStyle = '#ffb347';
        ctx.beginPath(); ctx.moveTo(-6, 6); ctx.lineTo(6, 6); ctx.lineTo(0, 14); ctx.closePath(); ctx.fill();
        if (p.data && p.data.on && G.mode === 'running') {
          const fl = 12 + Math.sin(G.time * 40) * 5 + G.world.rng() * 6;
          ctx.fillStyle = 'rgba(255, 120, 40, 0.9)';
          ctx.beginPath(); ctx.moveTo(-5, 12); ctx.lineTo(5, 12); ctx.lineTo(0, 12 + fl); ctx.closePath(); ctx.fill();
          ctx.fillStyle = 'rgba(255, 220, 120, 0.9)';
          ctx.beginPath(); ctx.moveTo(-3, 12); ctx.lineTo(3, 12); ctx.lineTo(0, 12 + fl * 0.6); ctx.closePath(); ctx.fill();
        }
        ctx.restore();
        return;
      }
      if (p.kind === 'ball') {
        ctx.fillStyle = '#4a4f57';
        ctx.beginPath(); ctx.arc(p.x, p.y, p.radius, 0, Math.PI * 2); ctx.fill();
        ctx.strokeStyle = '#22252a';
        ctx.lineWidth = 3;
        ctx.stroke();
        ctx.fillStyle = 'rgba(255,255,255,0.35)';
        ctx.beginPath(); ctx.arc(p.x - 7, p.y - 8, 6, 0, Math.PI * 2); ctx.fill();
        return;
      }
      // Plain joint.
      ctx.fillStyle = '#2c2118';
      ctx.beginPath(); ctx.arc(p.x, p.y, 4.5, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = '#ffd94d';
      ctx.beginPath(); ctx.arc(p.x, p.y, 1.8, 0, Math.PI * 2); ctx.fill();
    });
  }

  function drawParticles() {
    G.particles.forEach(function (p) {
      const a = Math.max(0, p.life / p.max);
      ctx.globalAlpha = a;
      ctx.fillStyle = p.color;
      if (p.shape === 'rect') {
        ctx.save();
        ctx.translate(p.x, p.y);
        ctx.rotate((p.spin || 0) * (p.max - p.life));
        ctx.fillRect(-p.size / 2, -p.size / 2, p.size, p.size * 0.6);
        ctx.restore();
      } else {
        ctx.beginPath(); ctx.arc(p.x, p.y, p.size, 0, Math.PI * 2); ctx.fill();
      }
    });
    ctx.globalAlpha = 1;
    // Wind streaks.
    ctx.strokeStyle = 'rgba(255,255,255,0.55)';
    ctx.lineWidth = 2;
    G.windGusts.forEach(function (g) {
      ctx.globalAlpha = Math.max(0, g.life);
      ctx.beginPath();
      ctx.moveTo(g.x, g.y);
      ctx.lineTo(g.x - g.dir * 46, g.y + 4);
      ctx.stroke();
    });
    ctx.globalAlpha = 1;
  }

  function drawGhost() {
    if (!G.drag || G.mode !== 'build') return;
    const d = G.drag;
    const s = snapPoint(G.mouse.x, G.mouse.y);
    const len = Math.hypot(s.x - d.x0, s.y - d.y0);
    ctx.save();
    ctx.strokeStyle = len > BEAM_MAX ? 'rgba(255,70,50,0.9)' : 'rgba(255,255,255,0.9)';
    ctx.lineWidth = 4;
    ctx.setLineDash([8, 6]);
    ctx.beginPath(); ctx.moveTo(d.x0, d.y0); ctx.lineTo(s.x, s.y); ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = '#fff';
    ctx.font = 'bold 13px "Trebuchet MS", sans-serif';
    ctx.fillText(Math.round(len) + 'px · ' + COSTS[d.tool] + ' budget', s.x + 12, s.y - 10);
    ctx.restore();
  }

  function render() {
    ctx.save();
    if (G.shake > 0.2) {
      ctx.translate((G.world ? G.world.rng() : Math.random() - 0.5) * G.shake, (G.world ? G.world.rng() : Math.random() - 0.5) * G.shake);
    }
    drawBackground();
    drawGround();
    drawHeightLine();
    drawFlag();
    if (G.world) {
      drawConstraints();
      drawPoints();
    }
    drawParticles();
    drawGhost();
    ctx.restore();
    // Gravity-flip banner.
    if (G.world && G.world.gravityDir < 0) {
      ctx.fillStyle = 'rgba(20,20,60,0.75)';
      ctx.fillRect(W / 2 - 130, 52, 260, 30);
      ctx.fillStyle = '#a8c8ff';
      ctx.font = 'bold 16px "Trebuchet MS", sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('⬆ GRAVITY FLIPPED — press G', W / 2, 73);
      ctx.textAlign = 'left';
    }
  }

  function updateHud() {
    if (!G.stage) return;
    $('hud-stage').textContent = G.stage.short;
    $('hud-goal').textContent = G.stage.goal;
    $('hud-budget').innerHTML = 'Budget <b>' + G.budgetLeft + '</b> / ' + G.stage.budget;
    $('hud-budget').classList.toggle('low', G.budgetLeft < 30);
    const parts = G.world ? G.world.constraints.filter(function (c) { return c.player && !c.broken; }).length : 0;
    $('hud-parts').innerHTML = 'Parts <b>' + parts + '</b>';
    const m = Math.floor(G.simTime / 60), s = Math.floor(G.simTime % 60);
    $('hud-timer').textContent = '⏱ ' + m + ':' + String(s).padStart(2, '0');
    $('hud-score').innerHTML = 'Score <b>' + G.totalScore + '</b>';
  }

  /* ---------- Title scene: a pretty pre-built grove behind the menu ---------- */
  function setupTitleScene() {
    G.stage = LEVELS.STAGES[0];
    G.world = new World({ gravity: 1400, seed: seed, ground: [{ x1: -200, y1: 640, x2: 1500, y2: 640 }] });
    G.cargo = [];
    G.wheels = [];
    G.particles = [];
    G.windGusts = [];
    scatter(G.world.rng);
    // A little bridge over a pond, a cart, balloons — pure decoration.
    const w = G.world;
    const posts = [[300, 640], [520, 640], [760, 640], [980, 640]];
    const tops = [];
    posts.forEach(function (pt) {
      const p = makePoint(pt[0], pt[1], { pinned: true, radius: 7, kind: 'anchor' });
      w.addPoint(p);
      const top = makePoint(pt[0], pt[1] - 90, { mass: 1, radius: 4, kind: 'joint' });
      w.addPoint(top);
      w.addConstraint(makeConstraint(p, top, { type: 'beam', stiffness: 1, breakAt: 0, material: 'wood' }));
      tops.push(top);
    });
    for (let i = 0; i + 1 < tops.length; i++) {
      w.addConstraint(makeConstraint(tops[i], tops[i + 1], { type: 'beam', stiffness: 1, breakAt: 0, material: 'wood' }));
      const mid = makePoint((tops[i].x + tops[i + 1].x) / 2, tops[i].y + 46, { mass: 1, radius: 4, kind: 'joint' });
      w.addPoint(mid);
      w.addConstraint(makeConstraint(tops[i], mid, { type: 'beam', stiffness: 1, breakAt: 0, material: 'wood' }));
      w.addConstraint(makeConstraint(mid, tops[i + 1], { type: 'beam', stiffness: 1, breakAt: 0, material: 'wood' }));
    }
    // A balloon trio floating above the bridge.
    const bp = makePoint(640, 300, { mass: 0.6, radius: 6, kind: 'balloon' });
    w.addPoint(bp);
    w.addConstraint(makeConstraint(tops[1], bp, { type: 'rope', stiffness: 1, breakAt: 0, material: 'rope' }));
    const bp2 = makePoint(700, 260, { mass: 0.6, radius: 6, kind: 'balloon' });
    w.addPoint(bp2);
    w.addConstraint(makeConstraint(tops[2], bp2, { type: 'rope', stiffness: 1, breakAt: 0, material: 'rope' }));
    makeCart(180, 600);
    G.mode = 'title';
  }

  /* ---------- Deterministic shot staging (?shot=...&seed=1) ---------- */
  function stageShot(name) {
    if (name === 'start') {
      setupTitleScene();
      showOnly('title-screen');
      hide($('hud')); hide($('toolbar')); hide($('hint'));
      return;
    }
    if (name === 'build') {
      loadStage(0, false);
      // Half a bridge, built by hand: an arch of two beams + a stay rope.
      placeBeam(520, 640, 620, 600, 'wood');
      placeBeam(620, 600, 720, 640, 'wood');
      placeBeam(620, 600, 780, 640, 'rope');
      // Ghost preview: the next beam toward the far bank.
      G.drag = { x0: 720, y0: 640, tool: 'wood' };
      G.mouse.x = 780; G.mouse.y = 640;
      hide($('toast'));
      return;
    }
    if (name === 'collapse') {
      loadStage(1, false);
      // A tall wooden tower, then shake it apart on a fixed script.
      let prev = null;
      const base = [560, 640, 720];
      const levels = 5;
      for (let l = 0; l < levels; l++) {
        const y = 640 - l * 62;
        const row = base.map(function (x) {
          const p = makePoint(x, y, { mass: 1, radius: 4, kind: 'joint' });
          p.player = true;
          G.world.addPoint(p);
          return p;
        });
        if (l === 0) {
          G.world.points.forEach(function (p) {
            if (p.pinned) {
              const near = row.reduce(function (best, q) {
                return Math.abs(q.x - p.x) < Math.abs(best.x - p.x) ? q : best;
              });
              const c = makeConstraint(p, near, { type: 'beam', stiffness: 1, breakAt: BREAK_WOOD, material: 'wood' });
              c.player = true;
              G.world.addConstraint(c);
            }
          });
        } else {
          for (let i = 0; i < row.length; i++) {
            const c = makeConstraint(prev[i], row[i], { type: 'beam', stiffness: 1, breakAt: BREAK_WOOD, material: 'wood' });
            c.player = true;
            G.world.addConstraint(c);
          }
          for (let i = 0; i + 1 < row.length; i++) {
            const c = makeConstraint(row[i], row[i + 1], { type: 'beam', stiffness: 1, breakAt: BREAK_WOOD, material: 'wood' });
            c.player = true;
            G.world.addConstraint(c);
            // Only the lower levels get diagonal bracing: the top sways and buckles.
            if (l <= 2) {
              const d = makeConstraint(prev[i], row[i + 1], { type: 'beam', stiffness: 1, breakAt: BREAK_WOOD, material: 'wood' });
              d.player = true;
              G.world.addConstraint(d);
            }
          }
        }
        prev = row;
      }
      // Fast-forward: run, shake hard from step 40, keep stepping to mid-collapse.
      G.mode = 'running';
      for (let s = 0; s < 170; s++) {
        if (s === 40) doQuake();
        if (s >= 40 && s < 150) {
          G.world.points.forEach(function (p) {
            if (p.invMass === 0) return;
            p.prevx -= (G.world.rng() - 0.5) * 4.2;
          });
        }
        G.simTime += DT;
        G.world.step(DT);
        const snapped = G.world.updateStress();
        snapped.forEach(function (c) {
          burst((c.a.x + c.b.x) / 2, (c.a.y + c.b.y) / 2, '#c98f4e', 8, 150);
        });
        updateParticles(DT);
      }
      G.mode = 'build';
      G.frozen = true;
      G.shake = 0; // a frozen frame must not jitter between renders
      hide($('toast'));
      return;
    }
    if (name === 'flight') {
      loadStage(3, false);
      // Balloon rig on the cargo, already up at the high flag: clear moment.
      const c = cargoCenter();
      if (c) {
        const b1 = makePoint(c.x - 20, c.y - 120, { mass: 0.6, radius: 6, kind: 'balloon' });
        const b2 = makePoint(c.x + 20, c.y - 120, { mass: 0.6, radius: 6, kind: 'balloon' });
        G.world.addPoint(b1); G.world.addPoint(b2);
        const rc1 = makeConstraint(G.cargo[0], b1, { type: 'rope', stiffness: 1, breakAt: 0, material: 'rope' });
        const rc2 = makeConstraint(G.cargo[1], b2, { type: 'rope', stiffness: 1, breakAt: 0, material: 'rope' });
        rc1.player = true; rc2.player = true;
        G.world.addConstraint(rc1);
        G.world.addConstraint(rc2);
        const th = makePoint(c.x + 34, c.y + 6, { mass: 1, radius: 7, kind: 'thruster', data: { on: true, angle: Math.PI } });
        G.world.addPoint(th);
        const tc = makeConstraint(G.cargo[2], th, { type: 'beam', stiffness: 1, breakAt: 0, material: 'iron' });
        tc.player = true;
        G.world.addConstraint(tc);
        // Lift the whole rig to the flag ledge.
        const dx = 1080 - c.x, dy = 235 - c.y;
        G.world.points.forEach(function (p) {
          if (p.pinned) return;
          p.x += dx; p.y += dy; p.prevx += dx; p.prevy += dy;
        });
        // A few gentle sways so it reads as flying, not pasted.
        G.mode = 'running';
        for (let s = 0; s < 40; s++) {
          G.simTime += DT;
          G.world.step(DT);
          updateParticles(DT);
        }
        G.mode = 'clear';
        G.won = true;
        $('clear-stars').textContent = '★★★';
        $('clear-text').textContent = 'Up, up and away — the cargo reached the high flag!';
        $('clear-score').textContent = 'Score +1485  ·  Total 1485';
        $('btn-next').textContent = 'Next stage ▶';
        showOnly('clear-screen');
        confetti(60);
        G.frozen = true;
        hide($('toast'));
      }
      return;
    }
  }

  /* ---------- Main loop ---------- */
  let last = 0;
  let acc = 0;
  function frame(t) {
    requestAnimationFrame(frame);
    if (!last) last = t;
    let dt = (t - last) / 1000;
    last = t;
    if (dt > 0.1) dt = 0.1;
    if (!G.frozen) {
      acc += dt;
      let n = 0;
      while (acc >= DT && n < 4) {
        stepGame(DT);
        acc -= DT;
        n++;
      }
      if (n === 4) acc = 0;
    }
    render();
    if (G.mode !== 'title') updateHud();
  }

  /* ---------- Boot ---------- */
  // Debug / playtest hook: lets automated checks inspect the live state.
  window.__girder = G;
  if (shotMode) {
    stageShot(shotMode);
  } else {
    setupTitleScene();
    showOnly('title-screen');
  }
  requestAnimationFrame(frame);
})();
