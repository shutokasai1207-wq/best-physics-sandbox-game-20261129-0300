/* Girder Grove — challenge stages and the sandbox.
 * Each stage: terrain, anchors (pinned attach points), cargo start,
 * flag position, budget, and a goal check. Pure data + tiny checks. */
'use strict';

var LEVELS = (function () {
  // Ground helpers: flat ground with a gap, a cliff, a valley...
  function flat(y) {
    return [{ x1: -200, y1: y, x2: 1500, y2: y }];
  }
  function gap(y, gx1, gx2) {
    return [
      { x1: -200, y1: y, x2: gx1, y2: y },
      { x1: gx2, y1: y, x2: 1500, y2: y },
    ];
  }

  const STAGES = [
    {
      id: 1,
      name: 'First Crossing',
      short: 'Stage 1 · First Crossing',
      goal: 'Bridge the river — carry the cart to the flag',
      budget: 120,
      timeLimit: 0,
      ground: gap(640, 520, 780),
      anchors: [
        { x: 480, y: 640 }, { x: 520, y: 640 },
        { x: 780, y: 640 }, { x: 820, y: 640 },
      ],
      cart: { x: 330, y: 600 },
      flag: { x: 1010, y: 640 },
      startParts: [],
      hint: 'Drag wood beams between the anchor posts to span the river.',
      winText: 'The cart rolled across your bridge to the flag!',
      loseText: 'The cart fell into the river. Rebuild it stronger!',
      // Win when the cart body centre gets close to the flag.
      checkWin: function (g) {
        const c = g.cargoCenter();
        return c && Math.hypot(c.x - this.flag.x, c.y - this.flag.y) < 90;
      },
      checkLose: function (g) {
        const c = g.cargoCenter();
        return !c || c.y > 700 || (g.simTime > 1 && c.x < 60);
      },
    },
    {
      id: 2,
      name: 'Tower High',
      short: 'Stage 2 · Tower High',
      goal: 'Raise a tower to the golden line — and hold it 5 seconds',
      budget: 150,
      timeLimit: 0,
      ground: flat(640),
      anchors: [
        { x: 560, y: 640 }, { x: 640, y: 640 }, { x: 720, y: 640 },
      ],
      cart: null,
      flag: null,
      heightLine: 300,
      startParts: [],
      hint: 'Triangles are strong! Brace every beam and mind the budget.',
      winText: 'Your tower touched the sky and held!',
      loseText: 'The tower came down. Triangles, bracing, patience…',
      checkWin: function (g) {
        // Some living (unbroken) part must reach above the line and stay.
        if (!g.highestPointY || g.highestPointY() > this.heightLine) return false;
        return g.holdTimer > 5;
      },
      checkLose: function (g) {
        return g.simTime > 8 && g.world.constraints.filter(function (c) { return !c.broken; }).length < 3;
      },
    },
    {
      id: 3,
      name: 'Quake Proof',
      short: 'Stage 3 · Quake Proof',
      goal: 'Shelter the cargo through the earthquake',
      budget: 160,
      timeLimit: 0,
      ground: flat(640),
      anchors: [
        { x: 480, y: 640 }, { x: 800, y: 640 },
      ],
      cart: { x: 640, y: 600 },
      flag: { x: 640, y: 640 },
      quakeAt: 6, // seconds after Run: the ground shakes
      startParts: [],
      hint: 'Build a roof over the cargo before you press Run — the quake comes at 6s.',
      winText: 'The shelter held and the cargo is safe!',
      loseText: 'The quake flattened your shelter. Brace the roof!',
      checkWin: function (g) {
        return g.simTime > g.stage.quakeAt + 4 && g.cargoAlive();
      },
      checkLose: function (g) {
        return !g.cargoAlive();
      },
    },
    {
      id: 4,
      name: 'Balloon Lift',
      short: 'Stage 4 · Balloon Lift',
      goal: 'Lift the cargo up to the high flag — balloons and thrusters!',
      budget: 140,
      timeLimit: 0,
      ground: flat(640),
      anchors: [
        { x: 300, y: 640 }, { x: 980, y: 640 },
      ],
      cart: { x: 640, y: 600 },
      flag: { x: 1080, y: 250 },
      platform: { x1: 1000, y1: 260, x2: 1180, y2: 260 },
      startParts: [],
      hint: 'Balloons lift, thrusters push. Float the cargo up to the ledge.',
      winText: 'Up, up and away — the cargo reached the high flag!',
      loseText: 'The cargo never made it up. More lift, less weight!',
      checkWin: function (g) {
        const c = g.cargoCenter();
        return c && Math.hypot(c.x - this.flag.x, c.y - this.flag.y) < 95;
      },
      checkLose: function (g) {
        const c = g.cargoCenter();
        return !c || (g.simTime > 20 && c.y > 620 && c.x < 700);
      },
    },
    {
      id: 5,
      name: 'The Grand Span',
      short: 'Stage 5 · The Grand Span',
      goal: 'Span the wide gorge with a heavy cart — the final test',
      budget: 200,
      timeLimit: 0,
      ground: gap(640, 430, 880),
      anchors: [
        { x: 380, y: 640 }, { x: 430, y: 640 },
        { x: 880, y: 640 }, { x: 930, y: 640 },
        { x: 250, y: 640 }, { x: 1060, y: 640 },
      ],
      cart: { x: 250, y: 600 },
      flag: { x: 1100, y: 640 },
      startParts: [],
      hint: 'A long span needs triangles and ropes. Iron helps, but it is heavy.',
      winText: 'The grand span holds — you are the master of the grove!',
      loseText: 'The grand span fell. The grove believes in you — rebuild!',
      checkWin: function (g) {
        const c = g.cargoCenter();
        return c && Math.hypot(c.x - this.flag.x, c.y - this.flag.y) < 90;
      },
      checkLose: function (g) {
        const c = g.cargoCenter();
        return !c || c.y > 700;
      },
    },
  ];

  /* Sandbox: a flat meadow, generous budget, all toys unlocked. */
  const SANDBOX = {
    id: 0,
    name: 'Sandbox',
    short: 'Sandbox · Free build',
    goal: 'Build anything — then shake it, blow it, or drop an iron ball on it',
    budget: 999,
    timeLimit: 0,
    ground: flat(640),
    anchors: [
      { x: 200, y: 640 }, { x: 400, y: 640 }, { x: 880, y: 640 }, { x: 1080, y: 640 },
    ],
    cart: { x: 640, y: 600 },
    flag: null,
    startParts: [],
    hint: 'Free build! Try a balloon cart, a rope swing, a tower of springs…',
    winText: '',
    loseText: '',
    checkWin: function () { return false; },
    checkLose: function () { return false; },
  };

  return { STAGES: STAGES, SANDBOX: SANDBOX };
})();
