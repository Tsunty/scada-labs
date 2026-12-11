/* ==========================================================================
   Topic 5: Automated Industrial Conveyor Control System
   Plant + Sensors (Moving Avg) + PLC Controller (PI / Relay / Fixed / Manual)
   + Actuators + Deterministic Simulation & A/B Analysis
   ========================================================================== */

(function () {
  'use strict';

  const {
    initTheme, getTheme, createPRNG, MovingAverage, prepareCanvas,
    cssVar, ScadaChart, EventLog, renderABTable, exportCSV, initLoopStrip, clamp
  } = window.SCADA;

  const STORAGE_KEY = 'scada_conveyor_cfg_v1';

  const ALGO_DESCS = {
    pi_adaptive: 'Плавно модулирует частоту привода через ПИ-контур, снижает подачу при заполнении буфера и перегреве, автоматически расчищает заторы реверс-импульсом.',
    relay: 'Релейный закон с гистерезисом: 100% скорость до порога буфера, затем полный стоп до снижения на 30%. Вызывает частые пуски, скачки тока и нагрев двигателя.',
    fixed: 'Открытый контур по буферу: удерживает постоянную скорость без обратной связи. При всплеске подачи приводит к переполнению буфера и частым заторам.'
  };

  const SCENARIOS = {
    normal:       { feed: 55, defect: 12, pack: 54, ambient: 24, jamTick: -1, faultRange: null },
    peak:         { feed: 90, defect: 12, pack: 50, ambient: 26, jamTick: -1, faultRange: null },
    defect_wave:  { feed: 65, defect: 36, pack: 52, ambient: 24, jamTick: -1, faultRange: null },
    jam_heat:     { feed: 70, defect: 14, pack: 50, ambient: 38, jamTick: 55, faultRange: null },
    sensor_fault: { feed: 60, defect: 18, pack: 52, ambient: 25, jamTick: -1, faultRange: [45, 110] }
  };

  const AB_SPECS = [
    { key: 'oee',          label: 'Индекс OEE',           unit: '%',    higherIsBetter: true,  digits: 1 },
    { key: 'packed',       label: 'Упаковано годных',     unit: 'шт',   higherIsBetter: true,  digits: 0 },
    { key: 'rejectAcc',    label: 'Точность отбраковки',  unit: '%',    higherIsBetter: true,  digits: 1 },
    { key: 'jams',         label: 'Заторов / переполн.',  unit: 'раз',  higherIsBetter: false, digits: 0 },
    { key: 'vfdSwitches',  label: 'Пуски/остановы ЧП',    unit: 'раз',  higherIsBetter: false, digits: 0 },
    { key: 'maxTemp',      label: 'Пик темп. привода',    unit: '°C',   higherIsBetter: false, digits: 1 },
    { key: 'energyKwh',    label: 'Энергопотребление',    unit: 'кВт·ч', higherIsBetter: false, digits: 2 }
  ];

  // DOM references
  const els = {
    canvas: document.getElementById('stageCanvas'),
    chart: document.getElementById('trendChart'),
    statusPill: document.getElementById('statusPill'),
    tickBadge: document.getElementById('tickBadge'),
    plantSummary: document.getElementById('plantSummary'),
    beltInfo: document.getElementById('beltInfo'),
    sensorLinkPill: document.getElementById('sensorLinkPill'),
    actSwitchCount: document.getElementById('actSwitchCount'),
    btnStartPause: document.getElementById('btnStartPause'),
    btnStep: document.getElementById('btnStep'),
    btnBatch: document.getElementById('btnBatch'),
    btnReset: document.getElementById('btnReset'),
    btnSaveBase: document.getElementById('btnSaveBase'),
    btnExport: document.getElementById('btnExport'),
    btnEstop: document.getElementById('btnEstop'),
    speedGroup: document.getElementById('speedGroup'),
    selAlgo: document.getElementById('selAlgo'),
    algoDesc: document.getElementById('algoDesc'),
    chkAuto: document.getElementById('chkAuto'),
    modePill: document.getElementById('modePill'),
    rngTargetSpeed: document.getElementById('rngTargetSpeed'),
    lblTargetSpeed: document.getElementById('lblTargetSpeed'),
    rngBufThresh: document.getElementById('rngBufThresh'),
    lblBufThresh: document.getElementById('lblBufThresh'),
    rngTempLimit: document.getElementById('rngTempLimit'),
    lblTempLimit: document.getElementById('lblTempLimit'),
    rngWeightTol: document.getElementById('rngWeightTol'),
    lblWeightTol: document.getElementById('lblWeightTol'),
    manualBox: document.getElementById('manualBox'),
    rngManSpeed: document.getElementById('rngManSpeed'),
    lblManSpeed: document.getElementById('lblManSpeed'),
    btnManPush: document.getElementById('btnManPush'),
    btnManFan: document.getElementById('btnManFan'),
    btnManGate: document.getElementById('btnManGate'),
    selScenario: document.getElementById('selScenario'),
    rngFeedRate: document.getElementById('rngFeedRate'),
    lblFeedRate: document.getElementById('lblFeedRate'),
    rngDefectRate: document.getElementById('rngDefectRate'),
    lblDefectRate: document.getElementById('lblDefectRate'),
    rngPackRate: document.getElementById('rngPackRate'),
    lblPackRate: document.getElementById('lblPackRate'),
    btnInjJam: document.getElementById('btnInjJam'),
    btnInjDefect: document.getElementById('btnInjDefect'),
    btnClearJam: document.getElementById('btnClearJam'),
    abBody: document.getElementById('abBody'),
    baseLabel: document.getElementById('baseLabel'),
    eventLog: document.getElementById('eventLog'),
    // Telemetry tiles
    valSpeed: document.getElementById('valSpeed'),
    subSpeed: document.getElementById('subSpeed'),
    valBuffer: document.getElementById('valBuffer'),
    subBuffer: document.getElementById('subBuffer'),
    tileBuffer: document.getElementById('tileBuffer'),
    valTemp: document.getElementById('valTemp'),
    subTemp: document.getElementById('subTemp'),
    tileTemp: document.getElementById('tileTemp'),
    valCurrent: document.getElementById('valCurrent'),
    subCurrent: document.getElementById('subCurrent'),
    valWeight: document.getElementById('valWeight'),
    subWeight: document.getElementById('subWeight'),
    valPhoto: document.getElementById('valPhoto'),
    subPhoto: document.getElementById('subPhoto'),
    tilePhoto: document.getElementById('tilePhoto'),
    // Actuators
    actVfd: document.getElementById('actVfd'),
    ledVfd: document.getElementById('ledVfd'),
    actPusher: document.getElementById('actPusher'),
    ledPusher: document.getElementById('ledPusher'),
    actGate: document.getElementById('actGate'),
    ledGate: document.getElementById('ledGate'),
    actFan: document.getElementById('actFan'),
    ledFan: document.getElementById('ledFan'),
    // Loop strip live vals
    loopPlant: document.getElementById('loop-plant'),
    loopSensors: document.getElementById('loop-sensors'),
    loopCtrl: document.getElementById('loop-ctrl'),
    loopAct: document.getElementById('loop-act'),
    loopSim: document.getElementById('loop-sim')
  };

  // Persistent controller settings
  const cfg = {
    algo: 'pi_adaptive',
    auto: true,
    targetSpeed: 1.2,
    bufThresh: 75,
    tempLimit: 78,
    weightTol: 25,
    scenario: 'normal',
    feedRate: 55,
    defectRate: 12,
    packRate: 54
  };

  // Manual controls
  const manual = {
    speed: 1.0,
    fan: false,
    gate: true,
    pushPulse: 0
  };

  // Simulation state
  let state = null;
  let running = false;
  let speedMult = 1;
  let timerId = null;
  let baseline = null;
  let chart = null;
  let log = null;

  function loadSettings() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return;
      const saved = JSON.parse(raw);
      ['targetSpeed', 'bufThresh', 'tempLimit', 'weightTol'].forEach((k) => {
        if (typeof saved[k] === 'number') cfg[k] = saved[k];
      });
    } catch (_) {}
  }

  function saveSettings() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify({
        targetSpeed: cfg.targetSpeed,
        bufThresh: cfg.bufThresh,
        tempLimit: cfg.tempLimit,
        weightTol: cfg.weightTol
      }));
    } catch (_) {}
  }

  function createInitialState() {
    const sc = SCENARIOS[cfg.scenario] || SCENARIOS.normal;
    return {
      tick: 0,
      rng: createPRNG(5052026),
      beltPos: 0,
      speedActual: 0,
      speedCmd: 0,
      prevVfdRunning: false,
      piIntegral: 0,
      relayStop: false,
      motorTemp: sc.ambient + 8,
      motorCurrent: 0,
      bufferLevel: 12,
      items: [],
      rejectedVisual: [],
      nextItemId: 1,
      spawnAccum: 0,
      forcedDefectBatch: 0,
      lastWeight: null,
      lastWeightOk: true,
      pusherAnim: 0,
      pusherCount: 0,
      gateOpen: 1,
      fanOn: false,
      estop: false,
      jammed: false,
      jamReverseTicks: 0,
      sensorFault: false,
      // Sensor filters
      speedFilter: new MovingAverage(3),
      tempFilter: new MovingAverage(3),
      bufFilter: new MovingAverage(3),
      // KPIs
      packedGood: 0,
      packedBad: 0,
      rejectedBad: 0,
      rejectedGood: 0,
      totalDefectsSeen: 0,
      jamsCount: 0,
      vfdSwitches: 0,
      activeTicks: 0,
      maxTemp: sc.ambient + 8,
      energyKwh: 0,
      history: []
    };
  }

  function resetSimulation(keepBaseline = true) {
    stopLoop();
    if (!keepBaseline) baseline = null;
    state = createInitialState();
    chart.clear();
    log.clear();
    log.add(0, 'INFO', `Сценарий «${els.selScenario.options[els.selScenario.selectedIndex].text}», алгоритм «${els.selAlgo.options[els.selAlgo.selectedIndex].text}».`);
    renderAll();
  }

  function computeKPIs() {
    const s = state;
    const totalProcessed = s.packedGood + s.packedBad + s.rejectedBad + s.rejectedGood;
    const availability = s.tick > 0 ? s.activeTicks / s.tick : 1;
    const quality = (s.packedGood + s.packedBad) > 0 ? s.packedGood / (s.packedGood + s.packedBad) : 1;
    const idealRate = Math.max(1, s.tick * 0.28);
    const performance = clamp(totalProcessed / idealRate, 0, 1);
    const oee = s.tick > 0 ? availability * quality * performance * 100 : 0;
    const rejectTotal = s.rejectedBad + s.packedBad;
    const rejectAcc = rejectTotal > 0 ? (s.rejectedBad / rejectTotal) * 100 : 100;
    return {
      oee,
      packed: s.packedGood,
      rejectAcc,
      jams: s.jamsCount,
      vfdSwitches: s.vfdSwitches,
      maxTemp: s.maxTemp,
      energyKwh: s.energyKwh
    };
  }

  function stepSimulation() {
    const s = state;
    const sc = SCENARIOS[cfg.scenario] || SCENARIOS.normal;
    s.tick += 1;

    // 1. Scenario scheduled events
    if (sc.jamTick > 0 && s.tick === sc.jamTick && !s.jammed) {
      s.jammed = true;
      s.jamsCount += 1;
      log.add(s.tick, 'ALARM', 'Обнаружен затор на участке пневмотолкателя (фотобарьер перекрыт)!');
    }
    const nowFault = !!(sc.faultRange && s.tick >= sc.faultRange[0] && s.tick <= sc.faultRange[1]);
    if (nowFault !== s.sensorFault) {
      s.sensorFault = nowFault;
      log.add(s.tick, nowFault ? 'ALARM' : 'INFO',
        nowFault ? 'Отказ оптического сканера ОТК! Потерян сигнал дефектоскопии.' : 'Оптический сканер ОТК восстановил связь.');
    }

    // 2. Sensor readings (with realistic minor measurement noise + 3-sample moving average)
    const noisySpeed = Math.max(0, s.speedActual + (s.rng() - 0.5) * 0.04);
    const noisyTemp = s.motorTemp + (s.rng() - 0.5) * 0.6;
    const noisyBuf = clamp(s.bufferLevel + (s.rng() - 0.5) * 1.4, 0, 100);
    const sensSpeed = s.speedFilter.push(noisySpeed);
    const sensTemp = s.tempFilter.push(noisyTemp);
    const sensBuf = s.bufFilter.push(noisyBuf);

    // 3. Controller Algorithm (PLC Logic)
    let cmdSpeed = 0;
    let cmdGate = 1;
    let cmdFan = s.fanOn;
    let triggerPusher = false;

    if (s.estop) {
      cmdSpeed = 0;
      cmdGate = 0;
      cmdFan = sensTemp > 45;
    } else if (!cfg.auto) {
      // Manual mode
      cmdSpeed = manual.speed;
      cmdGate = manual.gate ? 1 : 0;
      cmdFan = manual.fan;
      if (manual.pushPulse > 0) {
        triggerPusher = true;
        manual.pushPulse = 0;
      }
    } else {
      // Cooling fan hysteresis (shared across auto modes except fixed doesn't derate speed)
      if (sensTemp >= cfg.tempLimit - 14) cmdFan = true;
      else if (sensTemp <= cfg.tempLimit - 24) cmdFan = false;

      if (cfg.algo === 'pi_adaptive') {
        // Automatic jam-clear reverse pulse
        if (s.jammed) {
          if (s.jamReverseTicks === 0) {
            s.jamReverseTicks = 4;
            log.add(s.tick, 'CTRL', 'Антизатор ПЛК: включён короткий реверс-импульс для расчистки.');
          }
          s.jamReverseTicks -= 1;
          cmdSpeed = -0.35;
          cmdGate = 0;
          if (s.jamReverseTicks <= 0) {
            s.jammed = false;
            log.add(s.tick, 'CTRL', 'Антизатор ПЛК: затор успешно устранён, плавный пуск линии.');
          }
        } else {
          // Adaptive target speed considering buffer, motor temperature & sensor fault
          let desired = cfg.targetSpeed;
          if (sensBuf > cfg.bufThresh - 15) {
            const ratio = clamp((sensBuf - (cfg.bufThresh - 15)) / 30, 0, 1);
            desired *= (1 - 0.85 * ratio);
            cmdGate = ratio > 0.65 ? 0.35 : 0.7;
          }
          if (sensTemp > cfg.tempLimit - 6) {
            const tRatio = clamp((sensTemp - (cfg.tempLimit - 6)) / 14, 0, 0.65);
            desired *= (1 - tRatio);
          }
          if (s.sensorFault) {
            // Fail-safe slowdown when vision sensor fails
            desired = Math.min(desired, 0.55);
          }
          // PI feedback loop
          const err = desired - sensSpeed;
          s.piIntegral = clamp(s.piIntegral + err * 0.25, -0.6, 0.6);
          cmdSpeed = clamp(desired + 0.45 * err + s.piIntegral * 0.25, 0, 2.0);
          if (sensBuf > 96) {
            cmdSpeed = 0;
            cmdGate = 0;
          }
        }
      } else if (cfg.algo === 'relay') {
        if (s.jammed) {
          cmdSpeed = 0;
          cmdGate = 0;
        } else {
          if (sensBuf >= cfg.bufThresh) {
            if (!s.relayStop) {
              s.relayStop = true;
              log.add(s.tick, 'CTRL', `Релейный ПЛК: буфер ${sensBuf.toFixed(0)}% ≥ ${cfg.bufThresh}% → СТОП.`);
            }
          } else if (sensBuf <= Math.max(15, cfg.bufThresh - 30)) {
            if (s.relayStop) {
              s.relayStop = false;
              log.add(s.tick, 'CTRL', `Релейный ПЛК: буфер ${sensBuf.toFixed(0)}% → ПУСК 100%.`);
            }
          }
          if (sensTemp >= cfg.tempLimit + 6) {
            cmdSpeed = 0;
            cmdGate = 0;
          } else {
            cmdSpeed = s.relayStop ? 0 : cfg.targetSpeed;
            cmdGate = s.relayStop ? 0 : 1;
          }
        }
      } else {
        // Fixed speed (open-loop wrt buffer)
        cmdSpeed = s.jammed ? 0 : cfg.targetSpeed;
        cmdGate = s.jammed ? 0 : 1;
        cmdFan = sensTemp > cfg.tempLimit - 6;
      }
    }

    // Track VFD start/stop transitions (chattering KPI)
    const vfdRunningNow = Math.abs(cmdSpeed) > 0.08;
    if (vfdRunningNow !== s.prevVfdRunning) {
      s.vfdSwitches += 1;
      // Starting inrush heat/current spike for relay/fixed hard starts
      if (vfdRunningNow && cfg.algo !== 'pi_adaptive') {
        s.motorTemp += 1.6;
      }
      s.prevVfdRunning = vfdRunningNow;
    }

    s.speedCmd = cmdSpeed;
    s.gateOpen = cmdGate;
    s.fanOn = cmdFan;

    // 4. Plant Physics Update
    // Belt inertia
    const accel = cfg.algo === 'pi_adaptive' ? 0.42 : 0.72;
    s.speedActual += (s.speedCmd - s.speedActual) * accel;
    if (Math.abs(s.speedActual) < 0.01 && s.speedCmd === 0) s.speedActual = 0;

    if (s.speedActual > 0.12 && !s.jammed && !s.estop) {
      s.activeTicks += 1;
    }

    // Belt motion (normalized 0..1 across 12m conveyor; 1 tick = 0.25s => dx = v * 0.25 / 12)
    const dx = (s.speedActual * 0.28) / 10;
    s.beltPos = (s.beltPos + dx * 600) % 40;

    // Motor current & thermal balance
    const loadCount = s.items.length;
    const baseCurrent = Math.abs(s.speedActual) > 0.02
      ? 2.2 + Math.abs(s.speedActual) * 4.8 + loadCount * 0.35 + (s.jammed ? 6.5 : 0)
      : (s.jammed && s.speedCmd !== 0 ? 9.5 : 0.3);
    s.motorCurrent = baseCurrent;
    const powerKw = (s.motorCurrent * 0.38 * (s.fanOn ? 1.08 : 1.0));
    s.energyKwh += powerKw * (0.5 / 3600) * 18; // scaled shift equivalent

    const heatGain = (s.motorCurrent * s.motorCurrent) * 0.022 + (s.jammed ? 1.2 : 0);
    const coolLoss = (s.motorTemp - sc.ambient) * (s.fanOn ? 0.075 : 0.028);
    s.motorTemp = clamp(s.motorTemp + heatGain - coolLoss, sc.ambient, 118);
    if (s.motorTemp > s.maxTemp) s.maxTemp = s.motorTemp;

    if (s.motorTemp > cfg.tempLimit + 10 && s.tick % 10 === 0) {
      log.add(s.tick, 'ALARM', `Критический перегрев электропривода (${s.motorTemp.toFixed(1)} °C)!`);
    }

    // Spawn new items at feeder (x = 0.06)
    if (s.speedActual > 0.05 && s.gateOpen > 0.1 && !s.jammed) {
      s.spawnAccum += (cfg.feedRate / 100) * s.gateOpen * (0.28 + s.speedActual * 0.16);
      const minSpacingOk = !s.items.some((it) => it.x < 0.14);
      if (s.spawnAccum >= 1 && minSpacingOk) {
        s.spawnAccum -= 1;
        const isForced = s.forcedDefectBatch > 0;
        if (isForced) s.forcedDefectBatch -= 1;
        const isDefect = isForced ? true : (s.rng() * 100 < cfg.defectRate);
        const weightDefect = isDefect && s.rng() < 0.45;
        const visualDefect = isDefect && !weightDefect;
        const weight = weightDefect
          ? Math.round(500 + (s.rng() < 0.5 ? -1 : 1) * (cfg.weightTol + 14 + s.rng() * 35))
          : Math.round(500 + (s.rng() - 0.5) * (cfg.weightTol * 1.3));
        s.items.push({
          id: s.nextItemId++,
          x: 0.06,
          weight,
          visualDefect,
          weightDefect: Math.abs(weight - 500) > cfg.weightTol,
          scanned: false,
          flaggedReject: false
        });
      }
    }

    // Move items, run sensors at inspection arch (x ≈ 0.38), run diverter at x ≈ 0.66
    const remaining = [];
    for (const it of s.items) {
      it.x += dx;

      // Inspection arch (x in [0.35, 0.42])
      if (!it.scanned && it.x >= 0.36) {
        it.scanned = true;
        s.lastWeight = it.weight;
        const wBad = Math.abs(it.weight - 500) > cfg.weightTol;
        s.lastWeightOk = !wBad;
        // Optical defect detection (disabled during sensor fault)
        const vBad = s.sensorFault ? false : it.visualDefect;
        it.flaggedReject = wBad || vBad;
        if (it.visualDefect || wBad) s.totalDefectsSeen += 1;
      }

      // Pneumatic diverter zone (x in [0.64, 0.70])
      const inDiverterZone = it.x >= 0.64 && it.x <= 0.71;
      const shouldAutoKick = cfg.auto && it.flaggedReject && inDiverterZone;
      const shouldManKick = !cfg.auto && triggerPusher && inDiverterZone;

      if (shouldAutoKick || shouldManKick) {
        s.pusherAnim = 1.0;
        s.pusherCount += 1;
        if (it.visualDefect || it.weightDefect) s.rejectedBad += 1;
        else s.rejectedGood += 1;
        s.rejectedVisual.push({
          x: 0.67,
          y: 0,
          visualDefect: it.visualDefect,
          weightDefect: it.weightDefect
        });
        continue;
      }

      // End of conveyor -> Packaging Buffer (x >= 0.90)
      if (it.x >= 0.90) {
        if (s.bufferLevel >= 98) {
          // Buffer overflow causes jam!
          if (!s.jammed) {
            s.jammed = true;
            s.jamsCount += 1;
            log.add(s.tick, 'ALARM', 'Переполнение буфера упаковки! Возник затор на выходе линии.');
          }
          it.x = 0.89;
          remaining.push(it);
        } else {
          s.bufferLevel = clamp(s.bufferLevel + 7.5, 0, 100);
          if (it.visualDefect || it.weightDefect) s.packedBad += 1;
          else s.packedGood += 1;
        }
        continue;
      }

      if (it.x > 0.02) remaining.push(it);
    }
    s.items = remaining;

    // Manual pusher animation even when no box is directly under it
    if (triggerPusher && s.pusherAnim === 0) {
      s.pusherAnim = 1.0;
      s.pusherCount += 1;
    }

    // Animate rejected boxes sliding into reject chute
    s.rejectedVisual.forEach((r) => { r.y += 0.18; });
    s.rejectedVisual = s.rejectedVisual.filter((r) => r.y < 1.0);
    if (s.pusherAnim > 0) s.pusherAnim = Math.max(0, s.pusherAnim - 0.35);

    // Downstream packaging machine drains buffer
    const drain = (cfg.packRate / 100) * 3.1;
    s.bufferLevel = clamp(s.bufferLevel - drain, 0, 100);

    // Record chart & CSV history
    const point = {
      tick: s.tick,
      buffer: Number(s.bufferLevel.toFixed(1)),
      temp: Number(s.motorTemp.toFixed(1)),
      speed: Number(s.speedActual.toFixed(2)),
      current: Number(s.motorCurrent.toFixed(2))
    };
    s.history.push(point);
    chart.push(point);
  }

  /* ---------- SCADA Mimic Canvas Renderer ---------- */
  function drawStage() {
    const { ctx, w, h } = prepareCanvas(els.canvas);
    const isLight = getTheme() === 'light';
    const s = state;

    ctx.clearRect(0, 0, w, h);

    // Palette
    const frameCol = isLight ? '#475569' : '#334155';
    const frameDark = isLight ? '#ffffff' : '#1e293b';
    const hopperFill = isLight ? '#cbd5e1' : '#1e293b';
    const beltCol = isLight ? '#64748b' : '#1e2d42';
    const textCol = cssVar('--text') || '#e6eef9';
    const mutedCol = cssVar('--text-muted') || '#8ea4c2';
    const cyan = cssVar('--cyan') || '#22d3ee';
    const green = cssVar('--green') || '#10b981';
    const amber = cssVar('--amber') || '#f59e0b';
    const red = cssVar('--red') || '#f43f5e';

    const leftX = 48;
    const rightX = w - 132;
    const beltW = Math.max(240, rightX - leftX);
    const beltY = 178;
    const beltH = 26;

    // Zone labels at top
    ctx.font = '600 11px ' + (cssVar('--font-mono') || 'monospace');
    ctx.fillStyle = mutedCol;
    ctx.textAlign = 'center';
    ctx.fillText('1. ПОДАЧА', leftX + 42, 26);
    ctx.fillText('2. СЕНСОРНАЯ АРКА ОТК', leftX + beltW * 0.38, 26);
    ctx.fillText('3. СОРТИРОВКА', leftX + beltW * 0.67, 26);
    ctx.fillText('4. БУФЕР УПАКОВКИ', rightX + 62, 26);

    // Andon Signal Tower (top right)
    const andonX = w - 34;
    const andonY = 44;
    ctx.fillStyle = frameDark;
    ctx.fillRect(andonX - 10, andonY, 20, 62);
    ctx.strokeStyle = frameCol;
    ctx.strokeRect(andonX - 10, andonY, 20, 62);
    const andonState = (s.estop || s.jammed || s.motorTemp > cfg.tempLimit + 6) ? 'red'
      : (s.sensorFault || s.bufferLevel > cfg.bufThresh || s.motorTemp > cfg.tempLimit - 6) ? 'amber'
      : (s.speedActual > 0.05 ? 'green' : 'off');
    [
      { col: red, on: andonState === 'red', y: andonY + 12 },
      { col: amber, on: andonState === 'amber', y: andonY + 31 },
      { col: green, on: andonState === 'green', y: andonY + 50 }
    ].forEach((lamp) => {
      ctx.save();
      ctx.beginPath();
      ctx.arc(andonX, lamp.y, 6, 0, Math.PI * 2);
      ctx.fillStyle = lamp.on ? lamp.col : (isLight ? '#cbd5e1' : '#263448');
      if (lamp.on) {
        ctx.shadowColor = lamp.col;
        ctx.shadowBlur = 12;
      }
      ctx.fill();
      ctx.restore();
    });

    // Reject Chute (below diverter)
    const divX = leftX + beltW * 0.67;
    ctx.fillStyle = isLight ? 'rgba(225,29,72,0.08)' : 'rgba(244,63,94,0.1)';
    ctx.strokeStyle = red;
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.roundRect(divX - 38, beltY + beltH + 22, 76, 86, 8);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = red;
    ctx.font = '700 11px ' + (cssVar('--font-mono') || 'monospace');
    ctx.textAlign = 'center';
    ctx.fillText('БРАК', divX, beltY + beltH + 92);
    ctx.font = '11px ' + (cssVar('--font-mono') || 'monospace');
    ctx.fillText(`${s.rejectedBad + s.rejectedGood} шт`, divX, beltY + beltH + 104);

    // Feeder Hopper (left)
    ctx.fillStyle = hopperFill;
    ctx.strokeStyle = frameCol;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(leftX - 10, 62);
    ctx.lineTo(leftX + 74, 62);
    ctx.lineTo(leftX + 54, 134);
    ctx.lineTo(leftX + 10, 134);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    // Gate indicator bar
    ctx.fillStyle = s.gateOpen > 0.5 ? green : (s.gateOpen > 0 ? amber : red);
    ctx.fillRect(leftX + 10, 134, 44 * (1 - s.gateOpen * 0.75), 6);
    ctx.fillStyle = textCol;
    ctx.font = '10px ' + (cssVar('--font-mono') || 'monospace');
    ctx.fillText(`ЗАСЛОНКА ${Math.round(s.gateOpen * 100)}%`, leftX + 32, 54);

    // Conveyor Belt Body
    ctx.fillStyle = beltCol;
    ctx.strokeStyle = frameCol;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.roundRect(leftX, beltY, beltW, beltH, 13);
    ctx.fill();
    ctx.stroke();

    // Animated Belt Cleats
    ctx.save();
    ctx.beginPath();
    ctx.roundRect(leftX + 12, beltY + 3, beltW - 24, beltH - 6, 8);
    ctx.clip();
    ctx.strokeStyle = isLight ? 'rgba(255,255,255,0.45)' : 'rgba(148,163,184,0.28)';
    ctx.lineWidth = 2;
    const step = 28;
    const offset = ((s.beltPos % step) + step) % step;
    for (let x = leftX - step + offset; x < rightX + step; x += step) {
      ctx.beginPath();
      ctx.moveTo(x, beltY + 5);
      ctx.lineTo(x + 7, beltY + beltH / 2);
      ctx.lineTo(x, beltY + beltH - 5);
      ctx.stroke();
    }
    ctx.restore();

    // Rollers (Drive & Idler)
    [leftX + 14, rightX - 14].forEach((rx) => {
      ctx.beginPath();
      ctx.arc(rx, beltY + beltH / 2, 10, 0, Math.PI * 2);
      ctx.fillStyle = frameDark;
      ctx.fill();
      ctx.strokeStyle = cyan;
      ctx.lineWidth = 1.6;
      ctx.stroke();
      const ang = s.beltPos * 0.14;
      ctx.beginPath();
      ctx.moveTo(rx + Math.cos(ang) * 8, beltY + beltH / 2 + Math.sin(ang) * 8);
      ctx.lineTo(rx - Math.cos(ang) * 8, beltY + beltH / 2 - Math.sin(ang) * 8);
      ctx.stroke();
    });

    // Support legs
    ctx.strokeStyle = frameCol;
    ctx.lineWidth = 4;
    [leftX + 32, leftX + beltW * 0.5, rightX - 32].forEach((lx) => {
      ctx.beginPath();
      ctx.moveTo(lx, beltY + beltH);
      ctx.lineTo(lx, beltY + beltH + 74);
      ctx.stroke();
    });

    // Drive Motor + Thermal Glow (under left-center)
    const motX = leftX + beltW * 0.2;
    const motY = beltY + beltH + 34;
    const tempRatio = clamp((s.motorTemp - 35) / 55, 0, 1);
    const motCol = tempRatio > 0.72 ? red : (tempRatio > 0.42 ? amber : cyan);
    ctx.save();
    ctx.fillStyle = frameDark;
    ctx.strokeStyle = motCol;
    ctx.lineWidth = 2;
    if (tempRatio > 0.42) {
      ctx.shadowColor = motCol;
      ctx.shadowBlur = 12 * tempRatio;
    }
    ctx.beginPath();
    ctx.roundRect(motX - 44, motY, 88, 42, 7);
    ctx.fill();
    ctx.stroke();
    ctx.restore();
    ctx.fillStyle = textCol;
    ctx.font = '700 11px ' + (cssVar('--font-mono') || 'monospace');
    ctx.textAlign = 'center';
    ctx.fillText(`ПРИВОД ${s.motorTemp.toFixed(0)}°C`, motX, motY + 17);
    ctx.fillStyle = s.fanOn ? cyan : mutedCol;
    ctx.font = '10px ' + (cssVar('--font-mono') || 'monospace');
    ctx.fillText(s.fanOn ? '❄ ОБДУВ ВКЛ' : `${s.motorCurrent.toFixed(1)} А`, motX, motY + 32);

    // Inspection Arch (Optical Scanner + Checkweigher)
    const archX = leftX + beltW * 0.38;
    ctx.fillStyle = frameDark;
    ctx.strokeStyle = s.sensorFault ? red : cyan;
    ctx.lineWidth = 1.8;
    ctx.beginPath();
    ctx.roundRect(archX - 28, 72, 56, 30, 6);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = s.sensorFault ? red : cyan;
    ctx.font = '700 10px ' + (cssVar('--font-mono') || 'monospace');
    ctx.fillText(s.sensorFault ? 'ОТК СБОЙ' : 'ОТК КАМ', archX, 91);

    // Laser scan beam
    if (!s.sensorFault) {
      ctx.fillStyle = 'rgba(34, 211, 238, 0.14)';
      ctx.beginPath();
      ctx.moveTo(archX - 10, 102);
      ctx.lineTo(archX + 10, 102);
      ctx.lineTo(archX + 26, beltY);
      ctx.lineTo(archX - 26, beltY);
      ctx.closePath();
      ctx.fill();
    } else {
      ctx.strokeStyle = red;
      ctx.setLineDash([4, 4]);
      ctx.beginPath();
      ctx.moveTo(archX, 102);
      ctx.lineTo(archX, beltY);
      ctx.stroke();
      ctx.setLineDash([]);
    }

    // Checkweigher sensor pad under arch
    ctx.fillStyle = isLight ? '#cbd5e1' : '#263852';
    ctx.fillRect(archX - 24, beltY + beltH + 1, 48, 8);
    ctx.fillStyle = mutedCol;
    ctx.font = '10px ' + (cssVar('--font-mono') || 'monospace');
    ctx.fillText(s.lastWeight ? `${s.lastWeight} г` : 'ВЕСЫ', archX, beltY + beltH + 22);

    // Pneumatic Diverter Actuator (above belt at divX)
    ctx.fillStyle = frameDark;
    ctx.strokeStyle = frameCol;
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.roundRect(divX - 24, 72, 48, 30, 6);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = textCol;
    ctx.font = '700 10px ' + (cssVar('--font-mono') || 'monospace');
    ctx.fillText('ПНЕВМО', divX, 91);

    // Extending piston rod
    const strokeLen = 14 + s.pusherAnim * 66;
    ctx.strokeStyle = s.pusherAnim > 0.1 ? amber : '#94a3b8';
    ctx.lineWidth = 6;
    ctx.beginPath();
    ctx.moveTo(divX, 102);
    ctx.lineTo(divX, 102 + strokeLen);
    ctx.stroke();
    ctx.fillStyle = s.pusherAnim > 0.1 ? amber : frameCol;
    ctx.fillRect(divX - 14, 102 + strokeLen, 28, 7);

    // Draw items on the belt
    for (const it of s.items) {
      const ix = leftX + it.x * beltW;
      const boxW = 28;
      const boxH = 24;
      const iy = beltY - boxH - 1;
      const col = it.visualDefect ? red : (it.weightDefect ? amber : green);

      ctx.fillStyle = isLight ? '#ffffff' : '#162438';
      ctx.strokeStyle = col;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.roundRect(ix - boxW / 2, iy, boxW, boxH, 4);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = col;
      ctx.fillRect(ix - boxW / 2 + 2, iy + 2, boxW - 4, 5);

      ctx.fillStyle = textCol;
      ctx.font = '700 9px ' + (cssVar('--font-mono') || 'monospace');
      ctx.textAlign = 'center';
      ctx.fillText(it.visualDefect ? 'БРК' : (it.weightDefect ? 'ВЕС' : 'OK'), ix, iy + 18);
    }

    // Draw rejected boxes sliding into reject chute
    for (const r of s.rejectedVisual) {
      const rx = divX;
      const ry = beltY + beltH + 6 + r.y * 58;
      const col = r.visualDefect ? red : amber;
      ctx.fillStyle = isLight ? '#fff' : '#1b2638';
      ctx.strokeStyle = col;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.roundRect(rx - 13, ry, 26, 20, 4);
      ctx.fill();
      ctx.stroke();
    }

    // Output Packaging Buffer Tank (right side)
    const bufX = rightX + 18;
    const bufY = 92;
    const bufW = 86;
    const bufH = 196;

    ctx.fillStyle = isLight ? '#f1f5f9' : '#0f1a2a';
    ctx.strokeStyle = s.bufferLevel >= cfg.bufThresh ? (s.bufferLevel > 92 ? red : amber) : frameCol;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.roundRect(bufX, bufY, bufW, bufH, 8);
    ctx.fill();
    ctx.stroke();

    // Fill level bar inside buffer
    const fillH = (s.bufferLevel / 100) * (bufH - 8);
    const fillCol = s.bufferLevel > 90 ? red : (s.bufferLevel >= cfg.bufThresh ? amber : cyan);
    ctx.fillStyle = fillCol;
    ctx.globalAlpha = 0.35;
    ctx.fillRect(bufX + 4, bufY + bufH - 4 - fillH, bufW - 8, fillH);
    ctx.globalAlpha = 1;

    // Stacked box grid lines inside buffer fill
    const boxRows = Math.floor(fillH / 16);
    ctx.strokeStyle = fillCol;
    ctx.lineWidth = 1;
    for (let r = 0; r < boxRows; r++) {
      const by = bufY + bufH - 6 - (r + 1) * 16;
      ctx.strokeRect(bufX + 8, by + 2, bufW - 16, 13);
    }

    // Threshold dashed line on buffer
    const thY = bufY + bufH - 4 - (cfg.bufThresh / 100) * (bufH - 8);
    ctx.save();
    ctx.strokeStyle = amber;
    ctx.setLineDash([4, 3]);
    ctx.beginPath();
    ctx.moveTo(bufX, thY);
    ctx.lineTo(bufX + bufW, thY);
    ctx.stroke();
    ctx.restore();

    ctx.fillStyle = textCol;
    ctx.font = '700 13px ' + (cssVar('--font-mono') || 'monospace');
    ctx.textAlign = 'center';
    ctx.fillText(`${s.bufferLevel.toFixed(0)}%`, bufX + bufW / 2, bufY - 10);
    ctx.fillStyle = mutedCol;
    ctx.font = '10px ' + (cssVar('--font-mono') || 'monospace');
    ctx.fillText(`Упаковано: ${s.packedGood}`, bufX + bufW / 2, bufY + bufH + 16);

    // Jam / E-STOP overlay banner
    if (s.estop || s.jammed) {
      ctx.save();
      ctx.fillStyle = 'rgba(244, 63, 94, 0.16)';
      ctx.strokeStyle = red;
      ctx.lineWidth = 2;
      const bw = 290, bh = 36;
      const bx = (w - bw) / 2, by = h - 46;
      ctx.beginPath();
      ctx.roundRect(bx, by, bw, bh, 8);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = red;
      ctx.font = '700 12px ' + (cssVar('--font-mono') || 'monospace');
      ctx.textAlign = 'center';
      ctx.fillText(s.estop ? '⛔ АВАРИЙНЫЙ ОСТАНОВ (E-STOP)' : '⚠ ЗАТОР НА ЛИНИИ (ФОТОБАРЬЕР)', w / 2, by + 22);
      ctx.restore();
    }
  }

  function renderUI() {
    const s = state;
    const kpi = computeKPIs();

    // Header & status pill
    const mins = Math.floor(s.tick / 60);
    const secs = s.tick % 60;
    els.tickBadge.textContent = `Такт: ${s.tick} · ${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;

    let pillCls = 'pill pill-cyan';
    let pillTxt = running ? 'РАБОТА' : 'ПАУЗА';
    if (s.estop) { pillCls = 'pill pill-red pulse'; pillTxt = 'E-STOP'; }
    else if (s.jammed) { pillCls = 'pill pill-red pulse'; pillTxt = 'ЗАТОР'; }
    else if (s.sensorFault || s.motorTemp > cfg.tempLimit) { pillCls = 'pill pill-amber pulse'; pillTxt = 'ПРЕДУПРЕЖД.'; }
    else if (running) { pillCls = 'pill pill-green pulse'; pillTxt = 'В РАБОТЕ'; }
    els.statusPill.className = pillCls;
    els.statusPill.innerHTML = `<span class="pill-dot"></span><span>${pillTxt}</span>`;

    els.plantSummary.textContent = `Режим: ${cfg.auto ? 'АВТО' : 'РУЧНОЙ'} · ${s.estop ? 'АВАРИЙНЫЙ СТОП' : (s.jammed ? 'ЗАТОР' : 'Норма')}`;
    els.beltInfo.textContent = `Длина линии: 12 м · На ленте: ${s.items.length} шт · Отбраковано: ${s.rejectedBad + s.rejectedGood} · Упаковано: ${s.packedGood}`;

    // Sensors
    els.valSpeed.textContent = s.speedFilter.value.toFixed(2);
    els.subSpeed.textContent = `Уставка: ${cfg.targetSpeed.toFixed(2)} м/с`;
    els.valBuffer.textContent = Math.round(s.bufFilter.value);
    els.subBuffer.textContent = `Порог торможения: ${cfg.bufThresh}%`;
    els.tileBuffer.className = 'metric-tile' + (s.bufferLevel > 90 ? ' alarm' : (s.bufferLevel >= cfg.bufThresh ? ' warn' : ''));

    els.valTemp.textContent = s.tempFilter.value.toFixed(1);
    els.subTemp.textContent = `Лимит: ${cfg.tempLimit} °C`;
    els.tileTemp.className = 'metric-tile' + (s.motorTemp > cfg.tempLimit + 6 ? ' alarm' : (s.motorTemp >= cfg.tempLimit - 5 ? ' warn' : ''));

    els.valCurrent.textContent = s.motorCurrent.toFixed(1);
    els.subCurrent.textContent = `Мощность: ${(s.motorCurrent * 0.38).toFixed(2)} кВт`;

    els.valWeight.textContent = s.lastWeight === null ? '—' : s.lastWeight;
    els.subWeight.textContent = `Норма: 500 ± ${cfg.weightTol} г`;

    els.valPhoto.textContent = s.jammed ? 'ЗАТОР' : 'ЧИСТО';
    els.tilePhoto.className = 'metric-tile' + (s.jammed ? ' alarm' : '');

    els.sensorLinkPill.className = s.sensorFault ? 'pill pill-red pulse' : 'pill pill-green';
    els.sensorLinkPill.innerHTML = `<span class="pill-dot"></span>${s.sensorFault ? 'ОПТИКА: СБОЙ' : 'ОПТИКА: ОК'}`;

    // Actuators
    const vfdPct = Math.round((Math.abs(s.speedActual) / 2.0) * 100);
    els.actVfd.textContent = `${vfdPct}% · ${(vfdPct * 0.5).toFixed(1)} Гц${s.speedActual < -0.05 ? ' (РЕВЕРС)' : ''}`;
    els.ledVfd.className = 'led' + (s.estop || s.jammed ? ' on-red' : (vfdPct > 2 ? ' on-green' : ''));

    els.actPusher.textContent = `${s.pusherAnim > 0.1 ? 'Выдвинут' : 'Исходное'} · ${s.pusherCount} сраб.`;
    els.ledPusher.className = 'led' + (s.pusherAnim > 0.1 ? ' on-amber' : '');

    els.actGate.textContent = s.gateOpen > 0.8 ? 'Открыта 100%' : (s.gateOpen > 0 ? `Прикрыта ${Math.round(s.gateOpen * 100)}%` : 'Закрыта 0%');
    els.ledGate.className = 'led' + (s.gateOpen > 0.8 ? ' on-green' : (s.gateOpen > 0 ? ' on-amber' : ' on-red'));

    els.actFan.textContent = s.fanOn ? 'Активен (обдув)' : 'Выключен';
    els.ledFan.className = 'led' + (s.fanOn ? ' on-cyan' : '');
    els.actSwitchCount.textContent = `Переключений ЧП: ${s.vfdSwitches}`;

    // 5-block loop strip live summary
    els.loopPlant.textContent = `Лента: ${s.speedActual.toFixed(2)} м/с · ${s.items.length} шт`;
    els.loopSensors.textContent = `Буфер: ${s.bufferLevel.toFixed(0)}% · T: ${s.motorTemp.toFixed(1)}°C`;
    els.loopCtrl.textContent = cfg.auto ? els.selAlgo.options[els.selAlgo.selectedIndex].text.split(' ')[0] : 'РУЧНОЙ';
    els.loopAct.textContent = `ЧП: ${vfdPct}% · Толкатель: ${s.pusherCount}`;
    els.loopSim.textContent = `OEE: ${kpi.oee.toFixed(1)}% · Заторов: ${kpi.jams}`;

    // A/B table
    renderABTable(els.abBody, AB_SPECS, kpi, baseline);
    els.baseLabel.textContent = baseline ? `База A: ${baseline.name} (t=${baseline.tick})` : 'База A: не задана';

    // E-STOP button label
    els.btnEstop.textContent = s.estop ? '✅ Снять E-STOP' : '⛔ E-STOP';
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
    if (timerId) {
      clearInterval(timerId);
      timerId = null;
    }
    els.btnStartPause.textContent = '▶ Запустить';
  }

  function scheduleTick() {
    if (timerId) clearInterval(timerId);
    const ms = Math.round(240 / speedMult);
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
      for (let i = 0; i < 200; i++) stepSimulation();
      log.add(state.tick, 'INFO', 'Выполнен ускоренный прогон 200 тактов.');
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
      exportCSV(`conveyor_${cfg.algo}_${cfg.scenario}.csv`, state.history);
    });

    els.btnEstop.addEventListener('click', () => {
      state.estop = !state.estop;
      log.add(state.tick, state.estop ? 'ALARM' : 'INFO',
        state.estop ? 'Активирован аварийный останов E-STOP оператором!' : 'Аварийный останов E-STOP снят.');
      renderAll();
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
      // Auto-snapshot baseline if current run had meaningful ticks
      if (state.tick >= 40) {
        const prevName = ALGO_DESCS[cfg.algo] ? cfg.algo : 'предыдущий';
        const labelMap = { pi_adaptive: 'ПИ + антизатор', relay: 'Релейный', fixed: 'Фикс. скорость' };
        baseline = { name: labelMap[prevName] || prevName, tick: state.tick, metrics: computeKPIs() };
      }
      cfg.algo = els.selAlgo.value;
      els.algoDesc.textContent = ALGO_DESCS[cfg.algo];
      resetSimulation(true);
    });

    els.chkAuto.addEventListener('change', () => {
      cfg.auto = els.chkAuto.checked;
      els.modePill.textContent = cfg.auto ? 'АВТО' : 'РУЧНОЙ';
      els.modePill.className = cfg.auto ? 'pill pill-green' : 'pill pill-amber';
      els.manualBox.style.display = cfg.auto ? 'none' : 'block';
      log.add(state.tick, 'CTRL', cfg.auto ? 'Переключение на автоматический контур ПЛК.' : 'Включено ручное управление оператором.');
      renderUI();
    });

    // Settings sliders
    els.rngTargetSpeed.addEventListener('input', () => {
      cfg.targetSpeed = Number(els.rngTargetSpeed.value);
      els.lblTargetSpeed.textContent = cfg.targetSpeed.toFixed(2) + ' м/с';
      saveSettings();
    });
    els.rngBufThresh.addEventListener('input', () => {
      cfg.bufThresh = Number(els.rngBufThresh.value);
      els.lblBufThresh.textContent = cfg.bufThresh + ' %';
      saveSettings();
      renderAll();
    });
    els.rngTempLimit.addEventListener('input', () => {
      cfg.tempLimit = Number(els.rngTempLimit.value);
      els.lblTempLimit.textContent = cfg.tempLimit + ' °C';
      chart.opts.thresholds[0].value = cfg.tempLimit;
      saveSettings();
      renderAll();
    });
    els.rngWeightTol.addEventListener('input', () => {
      cfg.weightTol = Number(els.rngWeightTol.value);
      els.lblWeightTol.textContent = '± ' + cfg.weightTol + ' г';
      saveSettings();
    });

    // Manual override controls
    els.rngManSpeed.addEventListener('input', () => {
      manual.speed = Number(els.rngManSpeed.value);
      els.lblManSpeed.textContent = manual.speed.toFixed(2) + ' м/с';
    });
    els.btnManPush.addEventListener('click', () => { manual.pushPulse = 1; });
    els.btnManFan.addEventListener('click', () => {
      manual.fan = !manual.fan;
      els.btnManFan.textContent = 'Вентилятор: ' + (manual.fan ? 'ВКЛ' : 'ВЫКЛ');
    });
    els.btnManGate.addEventListener('click', () => {
      manual.gate = !manual.gate;
      els.btnManGate.textContent = 'Заслонка: ' + (manual.gate ? 'ОТКР' : 'ЗАКР');
    });

    // Scenario & environment sliders
    els.selScenario.addEventListener('change', () => {
      cfg.scenario = els.selScenario.value;
      const sc = SCENARIOS[cfg.scenario];
      cfg.feedRate = sc.feed;
      cfg.defectRate = sc.defect;
      cfg.packRate = sc.pack;
      syncSliders();
      resetSimulation(true);
    });
    els.rngFeedRate.addEventListener('input', () => {
      cfg.feedRate = Number(els.rngFeedRate.value);
      els.lblFeedRate.textContent = cfg.feedRate + ' %';
    });
    els.rngDefectRate.addEventListener('input', () => {
      cfg.defectRate = Number(els.rngDefectRate.value);
      els.lblDefectRate.textContent = cfg.defectRate + ' %';
    });
    els.rngPackRate.addEventListener('input', () => {
      cfg.packRate = Number(els.rngPackRate.value);
      els.lblPackRate.textContent = cfg.packRate + ' %';
    });

    // Live disturbance buttons
    els.btnInjJam.addEventListener('click', () => {
      if (!state.jammed) {
        state.jammed = true;
        state.jamsCount += 1;
        log.add(state.tick, 'ALARM', 'Внесён ручной сбой: затор на участке сортировки!');
        renderAll();
      }
    });
    els.btnInjDefect.addEventListener('click', () => {
      state.forcedDefectBatch += 4;
      log.add(state.tick, 'WARN', 'Вброшена тестовая партия из 4 дефектных изделий.');
    });
    els.btnClearJam.addEventListener('click', () => {
      if (state.jammed) {
        state.jammed = false;
        state.jamReverseTicks = 0;
        log.add(state.tick, 'INFO', 'Затор на линии устранён оператором.');
        renderAll();
      }
    });

    window.addEventListener('resize', () => drawStage());
    window.addEventListener('scada-theme-change', () => drawStage());
  }

  function syncSliders() {
    els.rngTargetSpeed.value = cfg.targetSpeed;
    els.lblTargetSpeed.textContent = cfg.targetSpeed.toFixed(2) + ' м/с';
    els.rngBufThresh.value = cfg.bufThresh;
    els.lblBufThresh.textContent = cfg.bufThresh + ' %';
    els.rngTempLimit.value = cfg.tempLimit;
    els.lblTempLimit.textContent = cfg.tempLimit + ' °C';
    els.rngWeightTol.value = cfg.weightTol;
    els.lblWeightTol.textContent = '± ' + cfg.weightTol + ' г';
    els.rngFeedRate.value = cfg.feedRate;
    els.lblFeedRate.textContent = cfg.feedRate + ' %';
    els.rngDefectRate.value = cfg.defectRate;
    els.lblDefectRate.textContent = cfg.defectRate + ' %';
    els.rngPackRate.value = cfg.packRate;
    els.lblPackRate.textContent = cfg.packRate + ' %';
  }

  // Bootstrap
  initTheme();
  initLoopStrip();
  loadSettings();
  syncSliders();

  log = new EventLog(els.eventLog, 35);
  chart = new ScadaChart(els.chart, {
    maxPoints: 140,
    leftRange: [0, 110],
    rightRange: [0, 2.2],
    series: [
      { key: 'buffer', label: 'Буфер', color: '#22d3ee', fill: 'rgba(34,211,238,0.09)', unit: '%', axis: 'left' },
      { key: 'temp',   label: 'T привода', color: '#f59e0b', unit: '°C', axis: 'left' },
      { key: 'speed',  label: 'Скорость', color: '#10b981', unit: 'м/с', axis: 'right' }
    ],
    thresholds: [
      { value: cfg.tempLimit, label: 'Лимит T°', color: '#f43f5e', axis: 'left' }
    ]
  });

  bindEvents();
  resetSimulation(false);
})();
