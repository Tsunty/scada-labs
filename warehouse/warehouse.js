/* ==========================================================================
   Topic 8: Robotic Warehouse AMR Fleet Simulation
   14x9 Grid Topology + A* Congestion-Aware Routing + WMS/WCS Fleet Dispatcher
   + BMS Charging Scheduler + Fault Injection + A/B Comparison
   ========================================================================== */

(function () {
  'use strict';

  const {
    initTheme, getTheme, createPRNG, prepareCanvas,
    cssVar, ScadaChart, EventLog, renderABTable, exportCSV, initLoopStrip, clamp
  } = window.SCADA;

  const COLS = 14;
  const ROWS = 9;

  // Static map definitions
  const RACKS = [
    // Block A
    { x: 2, y: 1, code: 'A1' }, { x: 3, y: 1, code: 'A2' },
    { x: 2, y: 2, code: 'A3' }, { x: 3, y: 2, code: 'A4' },
    // Block B
    { x: 6, y: 1, code: 'B1' }, { x: 7, y: 1, code: 'B2' },
    { x: 6, y: 2, code: 'B3' }, { x: 7, y: 2, code: 'B4' },
    // Block C
    { x: 2, y: 4, code: 'C1' }, { x: 3, y: 4, code: 'C2' },
    { x: 2, y: 5, code: 'C3' }, { x: 3, y: 5, code: 'C4' },
    // Block D
    { x: 6, y: 4, code: 'D1' }, { x: 7, y: 4, code: 'D2' },
    { x: 6, y: 5, code: 'D3' }, { x: 7, y: 5, code: 'D4' },
    // Block E
    { x: 10, y: 1, code: 'E1' }, { x: 10, y: 2, code: 'E2' },
    { x: 10, y: 4, code: 'E3' }, { x: 10, y: 5, code: 'E4' }
  ];

  const STATIONS = [
    { x: 13, y: 1, id: 'S1' },
    { x: 13, y: 5, id: 'S2' }
  ];

  const DOCKS = [
    { x: 2, y: 8, id: 'D1' },
    { x: 5, y: 8, id: 'D2' },
    { x: 8, y: 8, id: 'D3' },
    { x: 11, y: 8, id: 'D4' }
  ];

  const RACK_SET = new Set(RACKS.map((r) => `${r.x},${r.y}`));

  const ALGO_DESCS = {
    smart: 'Назначает ближайшего свободного робота с учётом запаса хода, прокладывает A*-маршрут с весовым штрафом за пробки и заблаговременно отправляет AMR на зарядные доки.',
    greedy: 'Выбирает ближайшего свободного робота и кратчайший геометрический путь без учёта загруженности проходов — провоцирует скопления и ожидания в узких коридорах.',
    round_robin: 'Распределяет заказы строго по кругу (R1→R2→…→RN) без оценки дистанции и заряда — вызывает лишний холостой пробег и просадки батарей.'
  };

  const SCENARIOS = {
    normal:      { orderRate: 42, expressProb: 0.15, initBat: [82, 100], blockCenter: false, faultTick: -1 },
    rush:        { orderRate: 85, expressProb: 0.35, initBat: [85, 100], blockCenter: false, faultTick: -1 },
    bottleneck:  { orderRate: 58, expressProb: 0.20, initBat: [85, 100], blockCenter: true,  faultTick: -1 },
    low_battery: { orderRate: 50, expressProb: 0.20, initBat: [30, 44],  blockCenter: false, faultTick: -1 },
    robot_fault: { orderRate: 56, expressProb: 0.20, initBat: [85, 100], blockCenter: false, faultTick: 35 }
  };

  const AB_SPECS = [
    { key: 'completed',   label: 'Выполнено заказов',    unit: 'шт',   higherIsBetter: true,  digits: 0 },
    { key: 'avgCycle',    label: 'Ср. время цикла',      unit: 'такт', higherIsBetter: false, digits: 1 },
    { key: 'utilization', label: 'Загрузка флота',       unit: '%',    higherIsBetter: true,  digits: 1 },
    { key: 'waitPct',     label: 'Простои в пробках',    unit: '%',    higherIsBetter: false, digits: 1 },
    { key: 'distPerOrd',  label: 'Пробег на 1 заказ',    unit: 'м',    higherIsBetter: false, digits: 1 },
    { key: 'deadEvents',  label: 'Разрядов до 0%',       unit: 'раз',  higherIsBetter: false, digits: 0 },
    { key: 'queueLen',    label: 'Остаток в очереди',    unit: 'шт',   higherIsBetter: false, digits: 0 }
  ];

  const els = {
    canvas: document.getElementById('stageCanvas'),
    chart: document.getElementById('trendChart'),
    statusPill: document.getElementById('statusPill'),
    tickBadge: document.getElementById('tickBadge'),
    selectedRobotInfo: document.getElementById('selectedRobotInfo'),
    floorStats: document.getElementById('floorStats'),
    lidarPill: document.getElementById('lidarPill'),
    powerReadout: document.getElementById('powerReadout'),
    btnStartPause: document.getElementById('btnStartPause'),
    btnStep: document.getElementById('btnStep'),
    btnBatch: document.getElementById('btnBatch'),
    btnReset: document.getElementById('btnReset'),
    btnSaveBase: document.getElementById('btnSaveBase'),
    btnExport: document.getElementById('btnExport'),
    speedGroup: document.getElementById('speedGroup'),
    selAlgo: document.getElementById('selAlgo'),
    algoDesc: document.getElementById('algoDesc'),
    chkExpressPrio: document.getElementById('chkExpressPrio'),
    rngFleetSize: document.getElementById('rngFleetSize'),
    lblFleetSize: document.getElementById('lblFleetSize'),
    rngChargeThresh: document.getElementById('rngChargeThresh'),
    lblChargeThresh: document.getElementById('lblChargeThresh'),
    rngCongWeight: document.getElementById('rngCongWeight'),
    lblCongWeight: document.getElementById('lblCongWeight'),
    selScenario: document.getElementById('selScenario'),
    rngOrderRate: document.getElementById('rngOrderRate'),
    lblOrderRate: document.getElementById('lblOrderRate'),
    btnAddExpress: document.getElementById('btnAddExpress'),
    btnToggleBlock: document.getElementById('btnToggleBlock'),
    btnFaultRobot: document.getElementById('btnFaultRobot'),
    abBody: document.getElementById('abBody'),
    baseLabel: document.getElementById('baseLabel'),
    eventLog: document.getElementById('eventLog'),
    // Sensors
    valQueue: document.getElementById('valQueue'),
    subQueue: document.getElementById('subQueue'),
    tileQueue: document.getElementById('tileQueue'),
    valUtil: document.getElementById('valUtil'),
    subUtil: document.getElementById('subUtil'),
    valBat: document.getElementById('valBat'),
    subBat: document.getElementById('subBat'),
    tileBat: document.getElementById('tileBat'),
    valCong: document.getElementById('valCong'),
    subCong: document.getElementById('subCong'),
    tileCong: document.getElementById('tileCong'),
    valCycle: document.getElementById('valCycle'),
    valDist: document.getElementById('valDist'),
    subDist: document.getElementById('subDist'),
    // Actuators
    actDrives: document.getElementById('actDrives'),
    ledDrives: document.getElementById('ledDrives'),
    actLifts: document.getElementById('actLifts'),
    ledLifts: document.getElementById('ledLifts'),
    actDocks: document.getElementById('actDocks'),
    ledDocks: document.getElementById('ledDocks'),
    actStations: document.getElementById('actStations'),
    ledStations: document.getElementById('ledStations'),
    // Loop strip
    loopPlant: document.getElementById('loop-plant'),
    loopSensors: document.getElementById('loop-sensors'),
    loopCtrl: document.getElementById('loop-ctrl'),
    loopAct: document.getElementById('loop-act'),
    loopSim: document.getElementById('loop-sim')
  };

  const cfg = {
    algo: 'smart',
    expressPrio: true,
    fleetSize: 6,
    chargeThresh: 25,
    congWeight: 4.0,
    scenario: 'normal',
    orderRate: 42
  };

  let state = null;
  let running = false;
  let speedMult = 1;
  let timerId = null;
  let baseline = null;
  let selectedRobotId = null;
  let chart = null;
  let log = null;
  let gridGeom = { ox: 0, oy: 0, cell: 36 };

  function keyOf(x, y) {
    return `${x},${y}`;
  }

  function isRack(x, y) {
    return RACK_SET.has(keyOf(x, y));
  }

  function isWalkable(x, y, s, ignoreRobotId) {
    if (x < 0 || x >= COLS || y < 0 || y >= ROWS) return false;
    if (isRack(x, y)) return false;
    if (s.obstacles.has(keyOf(x, y))) return false;
    for (const r of s.robots) {
      if (r.id !== ignoreRobotId && r.faulted && r.x === x && r.y === y) return false;
    }
    return true;
  }

  // Returns an accessible aisle cell adjacent to a rack
  function pickupCellForRack(rack, s, fromX, fromY) {
    const dirs = [[0, -1], [0, 1], [-1, 0], [1, 0]];
    let best = null;
    let bestD = Infinity;
    for (const [dx, dy] of dirs) {
      const nx = rack.x + dx;
      const ny = rack.y + dy;
      if (isWalkable(nx, ny, s, null)) {
        const d = Math.abs(nx - fromX) + Math.abs(ny - fromY);
        if (d < bestD) {
          bestD = d;
          best = { x: nx, y: ny };
        }
      }
    }
    return best;
  }

  // Weighted A* pathfinder
  function findPath(sx, sy, gx, gy, s, robotId, useCongestion) {
    if (sx === gx && sy === gy) return [];
    const occMap = new Map();
    if (useCongestion) {
      for (const other of s.robots) {
        if (other.id === robotId) continue;
        occMap.set(keyOf(other.x, other.y), (occMap.get(keyOf(other.x, other.y)) || 0) + cfg.congWeight);
        // Also lightly penalize next 2 cells of other robot's path
        if (other.path && other.path.length) {
          for (let i = 0; i < Math.min(2, other.path.length); i++) {
            const pk = keyOf(other.path[i].x, other.path[i].y);
            occMap.set(pk, (occMap.get(pk) || 0) + cfg.congWeight * 0.45);
          }
        }
      }
    }

    const open = [{ x: sx, y: sy, g: 0, f: Math.abs(gx - sx) + Math.abs(gy - sy) }];
    const came = new Map();
    const gScore = new Map([[keyOf(sx, sy), 0]]);
    const closed = new Set();
    const dirs = [[1, 0], [-1, 0], [0, 1], [0, -1]];

    while (open.length) {
      let bi = 0;
      for (let i = 1; i < open.length; i++) {
        if (open[i].f < open[bi].f) bi = i;
      }
      const cur = open.splice(bi, 1)[0];
      const ck = keyOf(cur.x, cur.y);
      if (cur.x === gx && cur.y === gy) {
        const path = [];
        let k = ck;
        while (came.has(k)) {
          const [px, py] = k.split(',').map(Number);
          path.unshift({ x: px, y: py });
          k = came.get(k);
        }
        return path;
      }
      closed.add(ck);

      for (const [dx, dy] of dirs) {
        const nx = cur.x + dx;
        const ny = cur.y + dy;
        const nk = keyOf(nx, ny);
        if (closed.has(nk)) continue;
        if (!isWalkable(nx, ny, s, robotId)) continue;
        const penalty = useCongestion ? (occMap.get(nk) || 0) : 0;
        const ng = cur.g + 1 + penalty;
        if (ng < (gScore.get(nk) ?? Infinity)) {
          came.set(nk, ck);
          gScore.set(nk, ng);
          const h = Math.abs(gx - nx) + Math.abs(gy - ny);
          const existing = open.find((n) => n.x === nx && n.y === ny);
          if (existing) {
            existing.g = ng;
            existing.f = ng + h;
          } else {
            open.push({ x: nx, y: ny, g: ng, f: ng + h });
          }
        }
      }
    }
    return [];
  }

  function createInitialState() {
    const sc = SCENARIOS[cfg.scenario] || SCENARIOS.normal;
    const rng = createPRNG(8082026);
    const robots = [];
    for (let i = 0; i < cfg.fleetSize; i++) {
      const bat = Math.round(sc.initBat[0] + rng() * (sc.initBat[1] - sc.initBat[0]));
      robots.push({
        id: i + 1,
        label: 'R' + (i + 1),
        x: 0,
        y: Math.min(ROWS - 2, i + 1),
        battery: bat,
        state: 'idle', // idle | to_rack | picking | to_station | to_dock | charging | fault | dead
        order: null,
        target: null,
        dockId: null,
        path: [],
        waitTicks: 0,
        workTimer: 0,
        faulted: false
      });
    }

    const obstacles = new Set();
    if (sc.blockCenter) {
      obstacles.add(keyOf(4, 3));
      obstacles.add(keyOf(5, 3));
      obstacles.add(keyOf(8, 3));
    }

    const s = {
      tick: 0,
      rng,
      robots,
      obstacles,
      orders: [],
      nextOrderId: 1,
      rrCursor: 0,
      orderAccum: 0,
      // Heatmap of aisle visits/waits
      heat: new Map(),
      // KPIs
      completed: 0,
      totalCycleTicks: 0,
      totalMoves: 0,
      totalWaitTicks: 0,
      totalRobotTicks: 0,
      busyRobotTicks: 0,
      liftOps: 0,
      deadEvents: 0,
      history: []
    };

    // Seed 3 initial orders so action starts immediately
    for (let i = 0; i < 3; i++) spawnOrder(s, false);
    return s;
  }

  function spawnOrder(s, forceExpress) {
    const sc = SCENARIOS[cfg.scenario] || SCENARIOS.normal;
    const rack = RACKS[Math.floor(s.rng() * RACKS.length)];
    const station = STATIONS[Math.floor(s.rng() * STATIONS.length)];
    const express = forceExpress || (s.rng() < sc.expressProb);
    s.orders.push({
      id: s.nextOrderId++,
      rack,
      station,
      express,
      createdTick: s.tick
    });
  }

  function computeKPIs() {
    const s = state;
    const avgCycle = s.completed > 0 ? s.totalCycleTicks / s.completed : 0;
    const utilization = s.totalRobotTicks > 0 ? (s.busyRobotTicks / s.totalRobotTicks) * 100 : 0;
    const waitPct = s.totalRobotTicks > 0 ? (s.totalWaitTicks / s.totalRobotTicks) * 100 : 0;
    const distPerOrd = s.completed > 0 ? s.totalMoves / s.completed : 0;
    return {
      completed: s.completed,
      avgCycle,
      utilization,
      waitPct,
      distPerOrd,
      deadEvents: s.deadEvents,
      queueLen: s.orders.length
    };
  }

  function resetSimulation(keepBaseline = true) {
    stopLoop();
    if (!keepBaseline) baseline = null;
    state = createInitialState();
    selectedRobotId = null;
    chart.clear();
    log.clear();
    log.add(0, 'INFO', `Сценарий «${els.selScenario.options[els.selScenario.selectedIndex].text}», диспетчер «${els.selAlgo.options[els.selAlgo.selectedIndex].text}».`);
    renderAll();
  }

  function freeDockFor(r, s) {
    const occupied = new Set(s.robots.filter((o) => o.id !== r.id && o.dockId).map((o) => o.dockId));
    let best = null;
    let bestD = Infinity;
    for (const d of DOCKS) {
      if (occupied.has(d.id)) continue;
      const dist = Math.abs(r.x - d.x) + Math.abs(r.y - d.y);
      if (dist < bestD) {
        bestD = dist;
        best = d;
      }
    }
    return best;
  }

  function stepSimulation() {
    const s = state;
    const sc = SCENARIOS[cfg.scenario] || SCENARIOS.normal;
    s.tick += 1;

    // Fade congestion heatmap slightly
    for (const [k, v] of s.heat.entries()) {
      if (v <= 0.15) s.heat.delete(k);
      else s.heat.set(k, v * 0.92);
    }

    // Scheduled robot fault
    if (sc.faultTick > 0 && s.tick === sc.faultTick && s.robots.length >= 2) {
      const r2 = s.robots[1];
      if (!r2.faulted) {
        r2.faulted = true;
        r2.state = 'fault';
        r2.path = [];
        if (r2.order) {
          s.orders.unshift(r2.order);
          r2.order = null;
        }
        log.add(s.tick, 'ALARM', `Отказ привода ${r2.label} в ячейке (${r2.x},${r2.y})! Другие AMR перестраивают маршруты.`);
      }
    }

    // Spawn incoming orders
    s.orderAccum += (cfg.orderRate / 100) * 0.48;
    while (s.orderAccum >= 1) {
      s.orderAccum -= 1;
      if (s.orders.length < 30) spawnOrder(s, false);
    }

    // Sort queue if express priority is enabled
    if (cfg.expressPrio) {
      s.orders.sort((a, b) => (b.express ? 1 : 0) - (a.express ? 1 : 0) || a.createdTick - b.createdTick);
    }

    const useCongestion = cfg.algo === 'smart';

    // 1. WCS Controller: Battery scheduling & Order dispatching
    for (const r of s.robots) {
      if (r.faulted) continue;

      // Dead battery recovery (simulated operator swap after 12 ticks)
      if (r.state === 'dead') {
        r.workTimer -= 1;
        if (r.workTimer <= 0) {
          r.battery = 50;
          r.state = 'idle';
          log.add(s.tick, 'WARN', `${r.label}: заменена разряженная батарея оператором (50%).`);
        }
        continue;
      }

      // Charging state
      if (r.state === 'charging') {
        r.battery = clamp(r.battery + 6.5, 0, 100);
        if (r.battery >= 92) {
          r.state = 'idle';
          r.dockId = null;
          log.add(s.tick, 'CTRL', `${r.label} заряжен до ${Math.round(r.battery)}% — возвращён в строй.`);
        }
        continue;
      }

      // Proactive charging dispatch (smart & greedy check when idle; round_robin only when critically low)
      const chargeLimit = cfg.algo === 'round_robin' ? Math.max(10, cfg.chargeThresh - 10) : cfg.chargeThresh;
      if (r.state === 'idle' && r.battery <= chargeLimit) {
        const dock = freeDockFor(r, s);
        if (dock) {
          r.state = 'to_dock';
          r.dockId = dock.id;
          r.target = { x: dock.x, y: dock.y };
          r.path = findPath(r.x, r.y, dock.x, dock.y, s, r.id, useCongestion);
          log.add(s.tick, 'CTRL', `${r.label} (${Math.round(r.battery)}%) направлен на зарядный док ${dock.id}.`);
        }
      }
    }

    // Dispatch pending orders to idle robots
    if (s.orders.length > 0) {
      if (cfg.algo === 'round_robin') {
        // Strict rotation regardless of distance
        for (let tries = 0; tries < s.robots.length && s.orders.length > 0; tries++) {
          const r = s.robots[s.rrCursor % s.robots.length];
          s.rrCursor = (s.rrCursor + 1) % s.robots.length;
          if (r.state === 'idle' && !r.faulted) {
            assignOrderToRobot(r, s.orders.shift(), s, false);
          }
        }
      } else {
        // Smart or Greedy: assign each order to best idle robot
        const idleRobots = s.robots.filter((r) => r.state === 'idle' && !r.faulted);
        while (s.orders.length > 0 && idleRobots.length > 0) {
          const ord = s.orders[0];
          let bestIdx = -1;
          let bestScore = Infinity;
          for (let i = 0; i < idleRobots.length; i++) {
            const r = idleRobots[i];
            const dist = Math.abs(r.x - ord.rack.x) + Math.abs(r.y - ord.rack.y);
            // Smart mode prefers robots with healthy battery margin
            const batPenalty = (cfg.algo === 'smart' && r.battery < cfg.chargeThresh + 15) ? 6 : 0;
            const score = dist + batPenalty;
            if (score < bestScore) {
              bestScore = score;
              bestIdx = i;
            }
          }
          if (bestIdx === -1) break;
          const chosen = idleRobots.splice(bestIdx, 1)[0];
          s.orders.shift();
          assignOrderToRobot(chosen, ord, s, useCongestion);
        }
      }
    }

    // 2. Move Robots & Resolve Collisions
    // Priority order: carrying > express > to_dock > to_rack > idle
    const moveOrder = [...s.robots].sort((a, b) => {
      const p = (r) => (r.state === 'to_station' ? 4 : r.state === 'to_dock' ? 3 : r.state === 'to_rack' ? 2 : 1);
      return p(b) - p(a) || a.id - b.id;
    });

    const occupiedNow = new Map();
    for (const r of s.robots) occupiedNow.set(keyOf(r.x, r.y), r.id);

    for (const r of moveOrder) {
      s.totalRobotTicks += 1;
      if (r.faulted || r.state === 'dead' || r.state === 'charging') continue;

      if (r.state !== 'idle') s.busyRobotTicks += 1;

      // Picking animation pause (2 ticks)
      if (r.state === 'picking') {
        r.workTimer -= 1;
        if (r.workTimer <= 0) {
          r.state = 'to_station';
          r.target = { x: r.order.station.x, y: r.order.station.y };
          r.path = findPath(r.x, r.y, r.target.x, r.target.y, s, r.id, useCongestion);
          s.liftOps += 1;
        }
        continue;
      }

      if (r.state === 'idle') {
        // Move off dispatch station or dock if idling there so others aren't blocked
        if (STATIONS.some((st) => st.x === r.x && st.y === r.y) || DOCKS.some((d) => d.x === r.x && d.y === r.y)) {
          const dirs = [[-1, 0], [0, -1], [0, 1], [1, 0]];
          for (const [dx, dy] of dirs) {
            const nx = r.x + dx, ny = r.y + dy;
            if (isWalkable(nx, ny, s, r.id) && !occupiedNow.has(keyOf(nx, ny))) {
              occupiedNow.delete(keyOf(r.x, r.y));
              r.x = nx; r.y = ny;
              occupiedNow.set(keyOf(r.x, r.y), r.id);
              break;
            }
          }
        }
        continue;
      }

      // Ensure valid path exists
      if ((!r.path || r.path.length === 0) && r.target) {
        r.path = findPath(r.x, r.y, r.target.x, r.target.y, s, r.id, useCongestion);
      }

      if (r.path && r.path.length > 0) {
        const next = r.path[0];
        const nk = keyOf(next.x, next.y);
        const blockerId = occupiedNow.get(nk);
        const blockedByObstacle = !isWalkable(next.x, next.y, s, r.id);

        if (blockedByObstacle || (blockerId !== undefined && blockerId !== r.id)) {
          r.waitTicks += 1;
          s.totalWaitTicks += 1;
          s.heat.set(keyOf(r.x, r.y), Math.min(5, (s.heat.get(keyOf(r.x, r.y)) || 0) + 1.2));

          // Replan around obstacle or congestion
          if (blockedByObstacle || (useCongestion && r.waitTicks >= 1) || r.waitTicks >= 3) {
            r.path = findPath(r.x, r.y, r.target.x, r.target.y, s, r.id, true);
          }
          // Deadlock side-step if stuck >= 4 ticks
          if (r.waitTicks >= 4) {
            const dirs = [[1, 0], [-1, 0], [0, 1], [0, -1]];
            for (const [dx, dy] of dirs) {
              const nx = r.x + dx, ny = r.y + dy;
              if (isWalkable(nx, ny, s, r.id) && !occupiedNow.has(keyOf(nx, ny))) {
                occupiedNow.delete(keyOf(r.x, r.y));
                r.x = nx; r.y = ny;
                occupiedNow.set(keyOf(r.x, r.y), r.id);
                r.path = findPath(r.x, r.y, r.target.x, r.target.y, s, r.id, useCongestion);
                r.waitTicks = 0;
                break;
              }
            }
          }
        } else {
          // Execute step
          occupiedNow.delete(keyOf(r.x, r.y));
          r.x = next.x;
          r.y = next.y;
          occupiedNow.set(nk, r.id);
          r.path.shift();
          r.waitTicks = 0;
          s.totalMoves += 1;

          // Battery consumption
          const drain = r.state === 'to_station' ? 1.15 : 0.72;
          r.battery = Math.max(0, r.battery - drain);
          if (r.battery <= 0) {
            r.state = 'dead';
            r.workTimer = 12;
            r.path = [];
            s.deadEvents += 1;
            if (r.order) {
              s.orders.unshift(r.order);
              r.order = null;
            }
            log.add(s.tick, 'ALARM', `${r.label} полностью разряжен в проходе! Заказ возвращён в очередь.`);
            continue;
          }
        }
      }

      // Check target arrival
      if (r.target && r.x === r.target.x && r.y === r.target.y) {
        if (r.state === 'to_rack') {
          r.state = 'picking';
          r.workTimer = 2;
        } else if (r.state === 'to_station') {
          const cycle = s.tick - r.order.createdTick;
          s.completed += 1;
          s.totalCycleTicks += cycle;
          s.liftOps += 1;
          r.order = null;
          r.target = null;
          r.path = [];
          r.state = 'idle';
        } else if (r.state === 'to_dock') {
          r.state = 'charging';
          r.target = null;
          r.path = [];
        }
      }
    }

    // Record chart & CSV telemetry
    const avgBat = s.robots.reduce((acc, r) => acc + r.battery, 0) / s.robots.length;
    const activeCount = s.robots.filter((r) => r.state === 'to_rack' || r.state === 'picking' || r.state === 'to_station').length;
    const utilNow = (activeCount / s.robots.length) * 100;
    const point = {
      tick: s.tick,
      queue: s.orders.length,
      util: Number(utilNow.toFixed(1)),
      battery: Number(avgBat.toFixed(1)),
      completed: s.completed
    };
    s.history.push(point);
    chart.push(point);
  }

  function assignOrderToRobot(r, ord, s, useCongestion) {
    const pickCell = pickupCellForRack(ord.rack, s, r.x, r.y);
    if (!pickCell) {
      s.orders.push(ord);
      return;
    }
    r.order = ord;
    r.state = 'to_rack';
    r.target = pickCell;
    r.path = findPath(r.x, r.y, pickCell.x, pickCell.y, s, r.id, useCongestion);
  }

  /* ---------- Warehouse Floor Canvas Renderer ---------- */
  function drawStage() {
    const { ctx, w, h } = prepareCanvas(els.canvas);
    const isLight = getTheme() === 'light';
    const s = state;

    ctx.clearRect(0, 0, w, h);

    const padX = 24;
    const padY = 26;
    const cell = Math.floor(Math.min((w - padX * 2) / COLS, (h - padY * 2) / ROWS));
    const gridW = cell * COLS;
    const gridH = cell * ROWS;
    const ox = Math.floor((w - gridW) / 2);
    const oy = Math.floor((h - gridH) / 2);
    gridGeom = { ox, oy, cell };

    const textCol = cssVar('--text') || '#e6eef9';
    const mutedCol = cssVar('--text-muted') || '#8ea4c2';
    const cyan = cssVar('--cyan') || '#22d3ee';
    const green = cssVar('--green') || '#10b981';
    const amber = cssVar('--amber') || '#f59e0b';
    const red = cssVar('--red') || '#f43f5e';
    const violet = cssVar('--violet') || '#a78bfa';

    // Grid floor tiles
    for (let y = 0; y < ROWS; y++) {
      for (let x = 0; x < COLS; x++) {
        const px = ox + x * cell;
        const py = oy + y * cell;

        // Subtle aisle tile
        ctx.fillStyle = isLight ? '#f1f5f9' : '#0f1826';
        ctx.fillRect(px + 1, py + 1, cell - 2, cell - 2);

        // Congestion heatmap overlay
        const hVal = s.heat.get(keyOf(x, y)) || 0;
        if (hVal > 0.2) {
          ctx.fillStyle = `rgba(245, 158, 11, ${Math.min(0.45, hVal * 0.11)})`;
          ctx.fillRect(px + 1, py + 1, cell - 2, cell - 2);
        }

        ctx.strokeStyle = isLight ? 'rgba(15,23,42,0.07)' : 'rgba(148,163,184,0.09)';
        ctx.lineWidth = 1;
        ctx.strokeRect(px + 0.5, py + 0.5, cell - 1, cell - 1);
      }
    }

    // Zone headers
    ctx.font = '600 10px ' + (cssVar('--font-mono') || 'monospace');
    ctx.fillStyle = mutedCol;
    ctx.textAlign = 'left';
    ctx.fillText('ПАРКОВКА AMR', ox, oy - 8);
    ctx.textAlign = 'center';
    ctx.fillText('ЗОНА СТЕЛЛАЖЕЙ (RFID)', ox + gridW * 0.45, oy - 8);
    ctx.textAlign = 'right';
    ctx.fillText('ОТГРУЗКА S1/S2', ox + gridW, oy - 8);

    // Draw Racks
    const activeRackCodes = new Set(s.robots.filter((r) => r.order && r.state === 'to_rack').map((r) => r.order.rack.code));
    for (const rk of RACKS) {
      const px = ox + rk.x * cell;
      const py = oy + rk.y * cell;
      const targeted = activeRackCodes.has(rk.code);

      ctx.fillStyle = isLight ? '#cbd5e1' : '#1e2f47';
      ctx.strokeStyle = targeted ? cyan : (isLight ? '#64748b' : '#355070');
      ctx.lineWidth = targeted ? 2 : 1.2;
      ctx.beginPath();
      ctx.roundRect(px + 3, py + 3, cell - 6, cell - 6, 5);
      ctx.fill();
      ctx.stroke();

      // Rack shelf bars
      ctx.strokeStyle = isLight ? 'rgba(51,65,85,0.28)' : 'rgba(148,163,184,0.22)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(px + 6, py + cell * 0.35);
      ctx.lineTo(px + cell - 6, py + cell * 0.35);
      ctx.moveTo(px + 6, py + cell * 0.68);
      ctx.lineTo(px + cell - 6, py + cell * 0.68);
      ctx.stroke();

      ctx.fillStyle = targeted ? cyan : textCol;
      ctx.font = '700 10px ' + (cssVar('--font-mono') || 'monospace');
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(rk.code, px + cell / 2, py + cell / 2);
    }

    // Draw Pick/Dispatch Stations (right edge)
    for (const st of STATIONS) {
      const px = ox + st.x * cell;
      const py = oy + st.y * cell;
      ctx.fillStyle = 'rgba(16, 185, 129, 0.18)';
      ctx.strokeStyle = green;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.roundRect(px + 2, py + 2, cell - 4, cell - 4, 6);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = green;
      ctx.font = '700 11px ' + (cssVar('--font-mono') || 'monospace');
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(st.id, px + cell / 2, py + cell / 2);
    }

    // Draw Charging Docks (bottom row)
    for (const dk of DOCKS) {
      const px = ox + dk.x * cell;
      const py = oy + dk.y * cell;
      ctx.fillStyle = 'rgba(245, 158, 11, 0.14)';
      ctx.strokeStyle = amber;
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.roundRect(px + 3, py + 3, cell - 6, cell - 6, 5);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = amber;
      ctx.font = '700 10px ' + (cssVar('--font-mono') || 'monospace');
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('⚡' + dk.id, px + cell / 2, py + cell / 2);
    }

    // Draw Obstacles
    for (const obKey of s.obstacles) {
      const [oxc, oyc] = obKey.split(',').map(Number);
      const px = ox + oxc * cell;
      const py = oy + oyc * cell;
      ctx.fillStyle = 'rgba(244, 63, 94, 0.24)';
      ctx.strokeStyle = red;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.roundRect(px + 4, py + 4, cell - 8, cell - 8, 5);
      ctx.fill();
      ctx.stroke();

      // Hazard diagonal stripes
      ctx.beginPath();
      ctx.moveTo(px + 8, py + 8);
      ctx.lineTo(px + cell - 8, py + cell - 8);
      ctx.moveTo(px + cell - 8, py + 8);
      ctx.lineTo(px + 8, py + cell - 8);
      ctx.stroke();
    }

    // Draw Robot Paths (selected robot highlighted, others subtle)
    for (const r of s.robots) {
      if (!r.path || !r.path.length) continue;
      const isSel = selectedRobotId === r.id;
      ctx.save();
      ctx.strokeStyle = isSel ? violet : (r.state === 'to_station' ? green : cyan);
      ctx.globalAlpha = isSel ? 0.9 : 0.25;
      ctx.lineWidth = isSel ? 3 : 1.5;
      ctx.setLineDash([5, 4]);
      ctx.beginPath();
      ctx.moveTo(ox + (r.x + 0.5) * cell, oy + (r.y + 0.5) * cell);
      for (const p of r.path) {
        ctx.lineTo(ox + (p.x + 0.5) * cell, oy + (p.y + 0.5) * cell);
      }
      ctx.stroke();
      ctx.restore();
    }

    // Draw AMR Robots
    for (const r of s.robots) {
      const cx = ox + (r.x + 0.5) * cell;
      const cy = oy + (r.y + 0.5) * cell;
      const rad = cell * 0.36;

      let col = mutedCol;
      if (r.faulted || r.state === 'dead') col = red;
      else if (r.state === 'to_station') col = green;
      else if (r.state === 'to_rack' || r.state === 'picking') col = cyan;
      else if (r.state === 'to_dock' || r.state === 'charging' || r.waitTicks > 0) col = amber;

      // Selection halo
      if (selectedRobotId === r.id) {
        ctx.beginPath();
        ctx.arc(cx, cy, rad + 5, 0, Math.PI * 2);
        ctx.strokeStyle = violet;
        ctx.lineWidth = 2.5;
        ctx.stroke();
      }

      // Robot chassis
      ctx.save();
      ctx.fillStyle = isLight ? '#ffffff' : '#132135';
      ctx.strokeStyle = col;
      ctx.lineWidth = 2.4;
      if (r.state !== 'idle') {
        ctx.shadowColor = col;
        ctx.shadowBlur = 8;
      }
      ctx.beginPath();
      ctx.arc(cx, cy, rad, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.restore();

      // Carrying cargo crate badge
      if (r.state === 'to_station') {
        ctx.fillStyle = r.order && r.order.express ? amber : green;
        ctx.fillRect(cx - 5, cy - rad - 3, 10, 6);
      }

      // Robot ID label
      ctx.fillStyle = textCol;
      ctx.font = '700 10px ' + (cssVar('--font-mono') || 'monospace');
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(r.label, cx, cy - 1);

      // Tiny battery bar beneath label
      const bw = rad * 1.3;
      const bx = cx - bw / 2;
      const by = cy + rad - 4;
      ctx.fillStyle = isLight ? '#cbd5e1' : '#26364d';
      ctx.fillRect(bx, by, bw, 3);
      ctx.fillStyle = r.battery < 25 ? red : (r.battery < 50 ? amber : green);
      ctx.fillRect(bx, by, bw * (r.battery / 100), 3);
    }
  }

  function renderUI() {
    const s = state;
    const kpi = computeKPIs();

    els.tickBadge.textContent = `Такт: ${s.tick} · Заказов выполнено: ${s.completed}`;

    const anyFault = s.robots.some((r) => r.faulted || r.state === 'dead');
    let pillCls = running ? 'pill pill-green pulse' : 'pill pill-cyan';
    let pillTxt = running ? 'В РАБОТЕ' : 'ПАУЗА';
    if (anyFault) { pillCls = 'pill pill-red pulse'; pillTxt = 'СБОЙ AMR'; }
    else if (s.orders.length >= 12) { pillCls = 'pill pill-amber pulse'; pillTxt = 'ПИК ОЧЕРЕДИ'; }
    els.statusPill.className = pillCls;
    els.statusPill.innerHTML = `<span class="pill-dot"></span><span>${pillTxt}</span>`;

    const activeRobots = s.robots.filter((r) => r.state === 'to_rack' || r.state === 'picking' || r.state === 'to_station').length;
    const chargingRobots = s.robots.filter((r) => r.state === 'charging').length;
    const waitingRobots = s.robots.filter((r) => r.waitTicks > 0).length;
    const avgBat = s.robots.reduce((a, r) => a + r.battery, 0) / s.robots.length;
    const minBat = Math.min(...s.robots.map((r) => r.battery));
    const expressCnt = s.orders.filter((o) => o.express).length;

    els.floorStats.textContent = `Отгружено: ${s.completed} · В работе: ${activeRobots} AMR · Препятствий: ${s.obstacles.size}`;

    if (selectedRobotId) {
      const sr = s.robots.find((r) => r.id === selectedRobotId);
      if (sr) {
        const stMap = {
          idle: 'Свободен', to_rack: 'К стеллажу ' + (sr.order?.rack.code || ''),
          picking: 'Захват груза', to_station: 'К отгрузке ' + (sr.order?.station.id || ''),
          to_dock: 'На зарядку ' + (sr.dockId || ''), charging: 'Заряжается',
          fault: 'АВАРИЯ ПРИВОДА', dead: 'РАЗРЯЖЕН'
        };
        els.selectedRobotInfo.textContent = `Выбран ${sr.label}: ${stMap[sr.state] || sr.state} · АКБ ${Math.round(sr.battery)}% · (${sr.x},${sr.y})`;
      }
    } else {
      els.selectedRobotInfo.textContent = 'Кликните по роботу для трассировки пути · по проходу для барьера';
    }

    // Sensors
    els.valQueue.textContent = s.orders.length;
    els.subQueue.textContent = `Срочных (Express): ${expressCnt}`;
    els.tileQueue.className = 'metric-tile' + (s.orders.length >= 14 ? ' alarm' : (s.orders.length >= 8 ? ' warn' : ''));

    els.valUtil.textContent = kpi.utilization.toFixed(0);
    els.subUtil.textContent = `Активно: ${activeRobots} / ${s.robots.length}`;

    els.valBat.textContent = Math.round(avgBat);
    els.subBat.textContent = `Мин: ${Math.round(minBat)}%`;
    els.tileBat.className = 'metric-tile' + (minBat < 15 ? ' alarm' : (minBat < cfg.chargeThresh ? ' warn' : ''));

    els.valCong.textContent = kpi.waitPct.toFixed(1);
    els.subCong.textContent = `Ожиданий: ${s.totalWaitTicks} такт.`;
    els.tileCong.className = 'metric-tile' + (kpi.waitPct > 18 ? ' warn' : '');

    els.valCycle.textContent = s.completed > 0 ? kpi.avgCycle.toFixed(1) : '—';
    els.valDist.textContent = s.completed > 0 ? kpi.distPerOrd.toFixed(1) : '—';
    els.subDist.textContent = `Всего пробег: ${s.totalMoves} м`;

    els.lidarPill.className = (s.obstacles.size > 0 || anyFault) ? 'pill pill-amber' : 'pill pill-green';
    els.lidarPill.innerHTML = `<span class="pill-dot"></span>${s.obstacles.size > 0 || anyFault ? `ПРЕПЯТСТВИЙ: ${s.obstacles.size + (anyFault ? 1 : 0)}` : 'ПРОХОДЫ: ЧИСТО'}`;

    // Actuators
    els.actDrives.textContent = `${activeRobots} в движении · ${waitingRobots} ожид.`;
    els.ledDrives.className = 'led' + (anyFault ? ' on-red' : (activeRobots > 0 ? ' on-green' : ''));

    const carrying = s.robots.filter((r) => r.state === 'to_station' || r.state === 'picking').length;
    els.actLifts.textContent = `${carrying} с грузом · ${s.liftOps} операций`;
    els.ledLifts.className = 'led' + (carrying > 0 ? ' on-cyan' : '');

    els.actDocks.textContent = `Занято: ${chargingRobots} / ${DOCKS.length}`;
    els.ledDocks.className = 'led' + (chargingRobots > 0 ? ' on-amber' : '');
    els.powerReadout.textContent = `Мощность доков: ${(chargingRobots * 2.4).toFixed(1)} кВт`;

    els.actStations.textContent = `Выдано: ${s.completed} заказов`;
    els.ledStations.className = 'led' + (s.completed > 0 ? ' on-green' : '');

    // Loop strip live status
    els.loopPlant.textContent = `AMR: ${s.robots.length} · Барьеров: ${s.obstacles.size}`;
    els.loopSensors.textContent = `Очередь: ${s.orders.length} · АКБ: ${Math.round(avgBat)}%`;
    els.loopCtrl.textContent = els.selAlgo.options[els.selAlgo.selectedIndex].text.split(' ')[0];
    els.loopAct.textContent = `В пути: ${activeRobots} · Зарядка: ${chargingRobots}`;
    els.loopSim.textContent = `Выполнено: ${s.completed} · Пробки: ${kpi.waitPct.toFixed(1)}%`;

    // A/B table
    renderABTable(els.abBody, AB_SPECS, kpi, baseline);
    els.baseLabel.textContent = baseline ? `База A: ${baseline.name} (t=${baseline.tick})` : 'База A: не задана';
  }

  function renderAll() {
    drawStage();
    chart.draw();
    renderUI();
  }

  function startLoop() {
    if (running) return;
    running = true;
    els.btnStartPause.textContent = '⏸ Пауза';
    scheduleTick();
    renderUI();
  }

  function stopLoop() {
    running = false;
    if (timerId) { clearInterval(timerId); timerId = null; }
    els.btnStartPause.textContent = '▶ Запустить';
  }

  function scheduleTick() {
    if (timerId) clearInterval(timerId);
    const ms = Math.round(250 / speedMult);
    timerId = setInterval(() => {
      stepSimulation();
      renderAll();
    }, ms);
  }

  function bindEvents() {
    els.btnStartPause.addEventListener('click', () => {
      if (running) { stopLoop(); renderUI(); }
      else startLoop();
    });

    els.btnStep.addEventListener('click', () => {
      stopLoop();
      stepSimulation();
      renderAll();
    });

    els.btnBatch.addEventListener('click', () => {
      stopLoop();
      for (let i = 0; i < 250; i++) stepSimulation();
      log.add(state.tick, 'INFO', 'Выполнен ускоренный прогон 250 тактов.');
      renderAll();
    });

    els.btnReset.addEventListener('click', () => resetSimulation(true));

    els.btnSaveBase.addEventListener('click', () => {
      const name = els.selAlgo.options[els.selAlgo.selectedIndex].text.split('(')[0].trim();
      baseline = { name, tick: state.tick, metrics: computeKPIs() };
      log.add(state.tick, 'INFO', `Зафиксирована база A: «${name}» (такт ${state.tick}).`);
      renderUI();
    });

    els.btnExport.addEventListener('click', () => {
      exportCSV(`warehouse_${cfg.algo}_${cfg.scenario}.csv`, state.history);
    });

    els.speedGroup.querySelectorAll('button').forEach((btn) => {
      btn.addEventListener('click', () => {
        els.speedGroup.querySelectorAll('button').forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        speedMult = Number(btn.dataset.speed) || 1;
        if (running) scheduleTick();
      });
    });

    els.selAlgo.addEventListener('change', () => {
      if (state.tick >= 40) {
        const labelMap = { smart: 'Умный A*', greedy: 'Жадный', round_robin: 'Round-Robin' };
        baseline = { name: labelMap[cfg.algo] || cfg.algo, tick: state.tick, metrics: computeKPIs() };
      }
      cfg.algo = els.selAlgo.value;
      els.algoDesc.textContent = ALGO_DESCS[cfg.algo];
      resetSimulation(true);
    });

    els.chkExpressPrio.addEventListener('change', () => {
      cfg.expressPrio = els.chkExpressPrio.checked;
    });

    els.rngFleetSize.addEventListener('input', () => {
      cfg.fleetSize = Number(els.rngFleetSize.value);
      els.lblFleetSize.textContent = cfg.fleetSize + ' шт';
      resetSimulation(true);
    });

    els.rngChargeThresh.addEventListener('input', () => {
      cfg.chargeThresh = Number(els.rngChargeThresh.value);
      els.lblChargeThresh.textContent = cfg.chargeThresh + ' %';
    });

    els.rngCongWeight.addEventListener('input', () => {
      cfg.congWeight = Number(els.rngCongWeight.value);
      els.lblCongWeight.textContent = cfg.congWeight.toFixed(1);
    });

    els.selScenario.addEventListener('change', () => {
      cfg.scenario = els.selScenario.value;
      const sc = SCENARIOS[cfg.scenario];
      cfg.orderRate = sc.orderRate;
      els.rngOrderRate.value = cfg.orderRate;
      els.lblOrderRate.textContent = cfg.orderRate + ' %';
      resetSimulation(true);
    });

    els.rngOrderRate.addEventListener('input', () => {
      cfg.orderRate = Number(els.rngOrderRate.value);
      els.lblOrderRate.textContent = cfg.orderRate + ' %';
    });

    // Live disturbance buttons
    els.btnAddExpress.addEventListener('click', () => {
      for (let i = 0; i < 5; i++) spawnOrder(state, true);
      log.add(state.tick, 'WARN', 'Поступила пачка из 5 срочных Express-заказов!');
      renderAll();
    });

    els.btnToggleBlock.addEventListener('click', () => {
      const cells = [keyOf(4, 3), keyOf(5, 3)];
      if (state.obstacles.has(cells[0])) {
        cells.forEach((k) => state.obstacles.delete(k));
        log.add(state.tick, 'INFO', 'Центральный проход освобождён.');
      } else {
        cells.forEach((k) => state.obstacles.add(k));
        log.add(state.tick, 'WARN', 'Центральный проход перекрыт препятствием (4,3)–(5,3).');
      }
      renderAll();
    });

    els.btnFaultRobot.addEventListener('click', () => {
      const r2 = state.robots[1];
      if (!r2) return;
      r2.faulted = !r2.faulted;
      if (r2.faulted) {
        r2.state = 'fault';
        r2.path = [];
        if (r2.order) { state.orders.unshift(r2.order); r2.order = null; }
        log.add(state.tick, 'ALARM', `Оператор вызвал отказ ${r2.label} в ячейке (${r2.x},${r2.y}).`);
      } else {
        r2.state = 'idle';
        log.add(state.tick, 'INFO', `${r2.label} отремонтирован и возвращён в работу.`);
      }
      renderAll();
    });

    // Interactive Canvas click: select robot OR toggle obstacle on aisle cell
    els.canvas.addEventListener('click', (e) => {
      const rect = els.canvas.getBoundingClientRect();
      const mx = e.clientX - rect.left;
      const my = e.clientY - rect.top;
      const gx = Math.floor((mx - gridGeom.ox) / gridGeom.cell);
      const gy = Math.floor((my - gridGeom.oy) / gridGeom.cell);
      if (gx < 0 || gx >= COLS || gy < 0 || gy >= ROWS) return;

      const hitRobot = state.robots.find((r) => r.x === gx && r.y === gy);
      if (hitRobot) {
        selectedRobotId = selectedRobotId === hitRobot.id ? null : hitRobot.id;
        renderAll();
        return;
      }

      // Toggle obstacle if walkable aisle cell (not rack, station, dock, or robot)
      const isSpecial = isRack(gx, gy)
        || STATIONS.some((st) => st.x === gx && st.y === gy)
        || DOCKS.some((d) => d.x === gx && d.y === gy);
      if (!isSpecial) {
        const k = keyOf(gx, gy);
        if (state.obstacles.has(k)) {
          state.obstacles.delete(k);
          log.add(state.tick, 'INFO', `Убрано препятствие в ячейке (${gx},${gy}).`);
        } else {
          state.obstacles.add(k);
          log.add(state.tick, 'WARN', `Установлено препятствие в ячейке (${gx},${gy}).`);
        }
        renderAll();
      }
    });

    window.addEventListener('resize', () => drawStage());
    window.addEventListener('scada-theme-change', () => drawStage());
  }

  // Bootstrap
  initTheme();
  initLoopStrip();

  log = new EventLog(els.eventLog, 35);
  chart = new ScadaChart(els.chart, {
    maxPoints: 140,
    leftRange: [0, 24],
    rightRange: [0, 105],
    series: [
      { key: 'queue',   label: 'Очередь',  color: '#f59e0b', fill: 'rgba(245,158,11,0.1)', unit: 'шт', axis: 'left' },
      { key: 'util',    label: 'Загрузка', color: '#22d3ee', unit: '%', axis: 'right' },
      { key: 'battery', label: 'Ср. АКБ',  color: '#10b981', unit: '%', axis: 'right' }
    ],
    thresholds: [
      { value: cfg.chargeThresh, label: 'Порог АКБ', color: '#f43f5e', axis: 'right' }
    ]
  });

  bindEvents();
  resetSimulation(false);
})();
