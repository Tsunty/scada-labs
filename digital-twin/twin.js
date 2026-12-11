/* ==========================================================================
   Topic 9: Equipment Digital Twin Prototype (CNC Spindle Unit)
   Coupled Physical Asset + Parallel Virtual Physics Twin + Residual Vector
   (ΔT, ΔVib, ΔI) + Fault Classification + Predictive Derating + A/B Analysis
   ========================================================================== */

(function () {
  'use strict';

  const {
    initTheme, getTheme, createPRNG, prepareCanvas,
    cssVar, ScadaChart, EventLog, renderABTable, exportCSV, initLoopStrip, clamp
  } = window.SCADA;

  const ALGO_DESCS = {
    twin_predictive: 'Анализирует вектор невязок (ΔT, ΔVib, ΔI) и ресурс RUL: отличает дрейф датчика от реального дефекта, заблаговременно усиливает СОЖ и плавно снижает подачу/обороты до наступления аварии.',
    pid_reactive: 'Управляет СОЖ и защитой только по сырым показаниям датчиков без модели двойника: поздно реагирует на засор/износ и ошибочно тормозит станок при дрейфе термопары.',
    open_loop: 'Открытый контур без обратной связи по деградации и перегреву: удерживает фиксированные обороты и базовый расход СОЖ, что ведёт к аварийному отказу при дефектах.'
  };

  const SCENARIOS = {
    nominal:      { load: 65, wearRate: 0.14, clogTick: -1, driftTick: -1, heavyPulse: false },
    heavy_cut:    { load: 88, wearRate: 0.24, clogTick: -1, driftTick: -1, heavyPulse: true  },
    coolant_clog: { load: 72, wearRate: 0.18, clogTick: 35, driftTick: -1, heavyPulse: false },
    bearing_wear: { load: 74, wearRate: 0.52, clogTick: -1, driftTick: -1, heavyPulse: false },
    sensor_drift: { load: 68, wearRate: 0.15, clogTick: -1, driftTick: 40, heavyPulse: false }
  };

  const AB_SPECS = [
    { key: 'parts',       label: 'Выпущено деталей',     unit: 'шт',   higherIsBetter: true,  digits: 1 },
    { key: 'health',      label: 'Остаток ресурса RUL',  unit: '%',    higherIsBetter: true,  digits: 1 },
    { key: 'maxTemp',     label: 'Пик реальной T°',      unit: '°C',   higherIsBetter: false, digits: 1 },
    { key: 'maxVib',      label: 'Пик вибрации RMS',     unit: 'мм/с', higherIsBetter: false, digits: 2 },
    { key: 'overheatT',   label: 'Тактов в перегреве',   unit: 'такт', higherIsBetter: false, digits: 0 },
    { key: 'breakdowns',  label: 'Аварийных отказов',    unit: 'раз',  higherIsBetter: false, digits: 0 },
    { key: 'falseStops',  label: 'Ложных торможений',    unit: 'такт', higherIsBetter: false, digits: 0 }
  ];

  const els = {
    canvas: document.getElementById('stageCanvas'),
    chart: document.getElementById('trendChart'),
    statusPill: document.getElementById('statusPill'),
    tickBadge: document.getElementById('tickBadge'),
    diagPill: document.getElementById('diagPill'),
    twinSyncInfo: document.getElementById('twinSyncInfo'),
    twinRefSummary: document.getElementById('twinRefSummary'),
    powerMeta: document.getElementById('powerMeta'),
    btnStartPause: document.getElementById('btnStartPause'),
    btnStep: document.getElementById('btnStep'),
    btnBatch: document.getElementById('btnBatch'),
    btnReset: document.getElementById('btnReset'),
    btnSaveBase: document.getElementById('btnSaveBase'),
    btnExport: document.getElementById('btnExport'),
    btnMaint: document.getElementById('btnMaint'),
    speedGroup: document.getElementById('speedGroup'),
    selAlgo: document.getElementById('selAlgo'),
    algoDesc: document.getElementById('algoDesc'),
    chkAuto: document.getElementById('chkAuto'),
    modePill: document.getElementById('modePill'),
    rngTargetRpm: document.getElementById('rngTargetRpm'),
    lblTargetRpm: document.getElementById('lblTargetRpm'),
    rngLoad: document.getElementById('rngLoad'),
    lblLoad: document.getElementById('lblLoad'),
    rngTempAlarm: document.getElementById('rngTempAlarm'),
    lblTempAlarm: document.getElementById('lblTempAlarm'),
    manualBox: document.getElementById('manualBox'),
    rngManRpm: document.getElementById('rngManRpm'),
    lblManRpm: document.getElementById('lblManRpm'),
    rngManCool: document.getElementById('rngManCool'),
    lblManCool: document.getElementById('lblManCool'),
    selScenario: document.getElementById('selScenario'),
    btnInjClog: document.getElementById('btnInjClog'),
    btnInjBear: document.getElementById('btnInjBear'),
    btnInjDrift: document.getElementById('btnInjDrift'),
    abBody: document.getElementById('abBody'),
    baseLabel: document.getElementById('baseLabel'),
    eventLog: document.getElementById('eventLog'),
    // Sensors
    valRpm: document.getElementById('valRpm'),
    subRpm: document.getElementById('subRpm'),
    valTemp: document.getElementById('valTemp'),
    subTemp: document.getElementById('subTemp'),
    tileTemp: document.getElementById('tileTemp'),
    valVib: document.getElementById('valVib'),
    subVib: document.getElementById('subVib'),
    tileVib: document.getElementById('tileVib'),
    valCurr: document.getElementById('valCurr'),
    subCurr: document.getElementById('subCurr'),
    valAnomaly: document.getElementById('valAnomaly'),
    subAnomaly: document.getElementById('subAnomaly'),
    tileAnomaly: document.getElementById('tileAnomaly'),
    valRul: document.getElementById('valRul'),
    subRul: document.getElementById('subRul'),
    tileRul: document.getElementById('tileRul'),
    // Actuators
    actSpindle: document.getElementById('actSpindle'),
    ledSpindle: document.getElementById('ledSpindle'),
    actCoolant: document.getElementById('actCoolant'),
    ledCoolant: document.getElementById('ledCoolant'),
    actFeed: document.getElementById('actFeed'),
    ledFeed: document.getElementById('ledFeed'),
    actInterlock: document.getElementById('actInterlock'),
    ledInterlock: document.getElementById('ledInterlock'),
    // Loop strip
    loopPlant: document.getElementById('loop-plant'),
    loopSensors: document.getElementById('loop-sensors'),
    loopCtrl: document.getElementById('loop-ctrl'),
    loopAct: document.getElementById('loop-act'),
    loopSim: document.getElementById('loop-sim')
  };

  const cfg = {
    algo: 'twin_predictive',
    auto: true,
    targetRpm: 7500,
    load: 65,
    tempAlarm: 86,
    scenario: 'nominal'
  };

  const manual = {
    rpm: 6000,
    coolant: 50
  };

  let state = null;
  let running = false;
  let speedMult = 1;
  let timerId = null;
  let baseline = null;
  let chart = null;
  let log = null;

  function createInitialState() {
    return {
      tick: 0,
      rng: createPRNG(9092026),
      spindleAngle: 0,
      // Physical asset state (ground truth)
      rpmActual: 0,
      feedScale: 1.0,
      coolantCmd: 40,
      coolantEff: 1.0, // drops to 0.38 on clog
      bearingWear: 0,  // 0..100%
      sensorDrift: 0,  // +°C offset on thermocouple
      tempReal: 28,
      vibReal: 0.4,
      currReal: 1.2,
      // Raw sensor readings
      tempSens: 28,
      vibSens: 0.4,
      currSens: 1.2,
      // Parallel Virtual Digital Twin (ideal healthy physics model)
      tempTwin: 28,
      vibTwin: 0.4,
      currTwin: 1.2,
      // Residual vector & diagnosis
      resT: 0,
      resV: 0,
      resI: 0,
      anomalyScore: 0,
      diagnosis: 'НОРМА',
      diagLevel: 'green', // green | amber | red
      prevDiagnosis: 'НОРМА',
      // Interlock / breakdown
      interlockTrip: false,
      breakdown: false,
      // Sparks visual
      sparks: [],
      // KPIs
      parts: 0,
      maxTemp: 28,
      maxVib: 0.4,
      overheatTicks: 0,
      breakdowns: 0,
      falseStops: 0,
      history: []
    };
  }

  function computeKPIs() {
    const s = state;
    return {
      parts: s.parts,
      health: clamp(100 - s.bearingWear, 0, 100),
      maxTemp: s.maxTemp,
      maxVib: s.maxVib,
      overheatT: s.overheatTicks,
      breakdowns: s.breakdowns,
      falseStops: s.falseStops
    };
  }

  function resetSimulation(keepBaseline = true) {
    stopLoop();
    if (!keepBaseline) baseline = null;
    state = createInitialState();
    chart.clear();
    log.clear();
    log.add(0, 'INFO', `Сценарий «${els.selScenario.options[els.selScenario.selectedIndex].text}», режим «${els.selAlgo.options[els.selAlgo.selectedIndex].text}».`);
    renderAll();
  }

  function stepSimulation() {
    const s = state;
    const sc = SCENARIOS[cfg.scenario] || SCENARIOS.nominal;
    s.tick += 1;

    // 1. Scheduled scenario faults
    if (sc.clogTick > 0 && s.tick === sc.clogTick && s.coolantEff > 0.5) {
      s.coolantEff = 0.36;
      log.add(s.tick, 'WARN', 'В физическом узле возник засор канала СОЖ (эффективность охлаждения −64%).');
    }
    if (sc.driftTick > 0 && s.tick === sc.driftTick && s.sensorDrift === 0) {
      s.sensorDrift = 18;
      log.add(s.tick, 'WARN', 'Возник дрейф термопары подшипника (+18 °C к сырому сигналу).');
    }

    // Dynamic cutting load wave
    const pulse = sc.heavyPulse ? Math.sin(s.tick * 0.25) * 14 : Math.sin(s.tick * 0.14) * 5;
    const baseLoad = clamp(cfg.load + pulse, 15, 100);

    // 2. Digital Twin Residual & Fault Classification (from previous tick measurements)
    s.resT = s.tempSens - s.tempTwin;
    s.resV = Math.max(0, s.vibSens - s.vibTwin);
    s.resI = Math.max(0, s.currSens - s.currTwin);

    const normT = clamp(Math.abs(s.resT) / 22, 0, 1);
    const normV = clamp(s.resV / 3.8, 0, 1);
    const normI = clamp(s.resI / 6.5, 0, 1);
    s.anomalyScore = Math.round(clamp((normT * 0.42 + normV * 0.42 + normI * 0.16) * 100, 0, 100));

    // Diagnostic logic distinguishing fault root causes via residual signature
    let diag = 'НОРМА';
    let lvl = 'green';
    if (s.breakdown) {
      diag = 'АВАРИЙНЫЙ ОТКАЗ';
      lvl = 'red';
    } else if (s.resV > 1.4 && s.bearingWear > 22) {
      diag = 'ИЗНОС ПОДШИПНИКА';
      lvl = s.resV > 2.6 ? 'red' : 'amber';
    } else if (s.resT > 8.5 && s.resV < 0.7 && s.resI < 1.2 && s.sensorDrift > 0) {
      // High ΔT with clean vibration and nominal current => Thermocouple drift!
      diag = 'ДРЕЙФ ТЕРМОДАТЧИКА';
      lvl = 'amber';
    } else if (s.resT > 7.5 && s.coolantEff < 0.7) {
      diag = 'ЗАСОР КАНАЛА СОЖ';
      lvl = s.resT > 15 ? 'red' : 'amber';
    } else if (s.resT > 9.0) {
      diag = 'ТЕПЛОВАЯ АНОМАЛИЯ';
      lvl = 'amber';
    }
    s.diagnosis = diag;
    s.diagLevel = lvl;

    if (diag !== s.prevDiagnosis) {
      log.add(s.tick, lvl === 'red' ? 'ALARM' : (lvl === 'amber' ? 'WARN' : 'INFO'),
        `Диагноз цифрового двойника: ${diag} (ΔT=${s.resT.toFixed(1)}°C, ΔV=${s.resV.toFixed(2)} мм/с).`);
      s.prevDiagnosis = diag;
    }

    // 3. Controller Algorithm
    let cmdRpm = cfg.targetRpm;
    let cmdCoolant = 45;
    let cmdFeed = 1.0;

    if (s.breakdown) {
      cmdRpm = 0;
      cmdCoolant = 100;
      cmdFeed = 0;
      s.interlockTrip = true;
    } else if (!cfg.auto) {
      cmdRpm = manual.rpm;
      cmdCoolant = manual.coolant;
      cmdFeed = 1.0;
      s.interlockTrip = false;
    } else if (cfg.algo === 'twin_predictive') {
      // Uses virtual T_twin when sensor drift is diagnosed (soft-sensor resilience!)
      const trustedTemp = (diag === 'ДРЕЙФ ТЕРМОДАТЧИКА') ? s.tempTwin : s.tempSens;

      // Proactive coolant scaling from both temperature and residual ΔT
      const tempErr = Math.max(0, trustedTemp - 48);
      const resBoost = (diag === 'ЗАСОР КАНАЛА СОЖ' || diag === 'ИЗНОС ПОДШИПНИКА') ? 45 : 0;
      cmdCoolant = clamp(32 + tempErr * 1.9 + resBoost, 25, 100);

      // Predictive derating before alarm limits are reached
      if (diag === 'ЗАСОР КАНАЛА СОЖ') {
        cmdFeed = 0.68;
        cmdRpm = cfg.targetRpm * 0.76;
      } else if (diag === 'ИЗНОС ПОДШИПНИКА') {
        const wearFactor = clamp(1 - (s.bearingWear - 20) / 140, 0.45, 0.85);
        cmdFeed = wearFactor;
        cmdRpm = cfg.targetRpm * (0.58 + 0.35 * wearFactor);
      } else if (trustedTemp > cfg.tempAlarm - 8) {
        const r = clamp((trustedTemp - (cfg.tempAlarm - 8)) / 14, 0, 0.5);
        cmdFeed = 1 - r;
        cmdRpm = cfg.targetRpm * (1 - r * 0.6);
      }

      // Safe preventive interlock only if trusted temp or vibration truly critical
      if (trustedTemp >= cfg.tempAlarm + 6 || s.vibSens >= 7.2) {
        cmdRpm = 0;
        cmdFeed = 0;
        cmdCoolant = 100;
        s.interlockTrip = true;
      } else {
        s.interlockTrip = false;
      }
    } else if (cfg.algo === 'pid_reactive') {
      // Naive PID relying strictly on raw sensor temp & vib
      const rawErr = Math.max(0, s.tempSens - 55);
      cmdCoolant = clamp(30 + rawErr * 2.1, 25, 100);

      if (s.tempSens >= cfg.tempAlarm) {
        cmdRpm = cfg.targetRpm * 0.45;
        cmdFeed = 0.45;
        // Count false throttling if actual physical temp is totally fine (sensor drift!)
        if (s.tempReal < cfg.tempAlarm - 8) {
          s.falseStops += 1;
        }
      }
      if (s.tempSens >= cfg.tempAlarm + 10 || s.vibSens >= 7.8) {
        cmdRpm = 0;
        cmdFeed = 0;
        s.interlockTrip = true;
        if (s.tempReal < cfg.tempAlarm - 8) s.falseStops += 1;
      } else {
        s.interlockTrip = false;
      }
    } else {
      // Open-loop: no adaptive cooling or derating
      cmdRpm = cfg.targetRpm;
      cmdCoolant = 38;
      cmdFeed = 1.0;
      s.interlockTrip = false;
    }

    s.coolantCmd = cmdCoolant;
    s.feedScale = cmdFeed;

    // 4. Physical Asset Dynamics
    s.rpmActual += (cmdRpm - s.rpmActual) * 0.38;
    if (Math.abs(s.rpmActual) < 25 && cmdRpm === 0) s.rpmActual = 0;
    s.spindleAngle = (s.spindleAngle + (s.rpmActual / 1000) * 0.45) % (Math.PI * 2);

    const effLoad = s.rpmActual > 300 ? baseLoad * s.feedScale : 0;
    const rpmNorm = s.rpmActual / 10000;

    // Bearing wear accelerates steeply with high RPM, load, and thermal stress
    if (s.rpmActual > 300) {
      const thermalPenalty = s.tempReal > cfg.tempAlarm ? 2.4 : (s.tempReal > cfg.tempAlarm - 10 ? 1.35 : 1.0);
      const wearDelta = sc.wearRate * (0.4 + rpmNorm * 0.9) * (0.45 + effLoad / 120) * thermalPenalty;
      s.bearingWear = clamp(s.bearingWear + wearDelta, 0, 100);
    }

    // Physical current, vibration, and heat balance
    const wearFriction = (s.bearingWear / 100) * 4.8;
    s.currReal = s.rpmActual > 100
      ? 3.2 + rpmNorm * 8.5 + (effLoad / 100) * 7.5 + wearFriction
      : 0.8;

    const baseVib = s.rpmActual > 100
      ? 0.55 + rpmNorm * 1.15 + (effLoad / 100) * 0.65
      : 0.15;
    const wearVib = s.rpmActual > 100 ? Math.pow(s.bearingWear / 24, 1.45) * 1.15 : 0;
    s.vibReal = baseVib + wearVib;

    const heatIn = s.rpmActual > 100
      ? (rpmNorm * 5.8 + (effLoad / 100) * 4.6 + wearFriction * 1.15)
      : 0;
    const coolingPower = (0.045 + (s.coolantCmd / 100) * 0.125 * s.coolantEff);
    s.tempReal = clamp(s.tempReal + heatIn - (s.tempReal - 24) * coolingPower, 24, 132);

    // 5. Parallel Virtual Digital Twin (Ideal healthy physics given exact same inputs!)
    s.currTwin = s.rpmActual > 100
      ? 3.2 + rpmNorm * 8.5 + (effLoad / 100) * 7.5
      : 0.8;
    s.vibTwin = baseVib;
    const twinHeatIn = s.rpmActual > 100
      ? (rpmNorm * 5.8 + (effLoad / 100) * 4.6)
      : 0;
    const twinCoolPower = 0.045 + (s.coolantCmd / 100) * 0.125 * 1.0; // ideal 100% coolant efficiency
    s.tempTwin = clamp(s.tempTwin + twinHeatIn - (s.tempTwin - 24) * twinCoolPower, 24, 132);

    // 6. Sensor readings (physical truth + realistic noise + thermocouple drift)
    s.tempSens = s.tempReal + s.sensorDrift + (s.rng() - 0.5) * 0.45;
    s.vibSens = Math.max(0.1, s.vibReal + (s.rng() - 0.5) * 0.14);
    s.currSens = Math.max(0.2, s.currReal + (s.rng() - 0.5) * 0.25);

    // Track KPIs & Breakdown condition
    if (s.tempReal > s.maxTemp) s.maxTemp = s.tempReal;
    if (s.vibReal > s.maxVib) s.maxVib = s.vibReal;
    if (s.tempReal > cfg.tempAlarm) s.overheatTicks += 1;

    if (!s.breakdown && (s.tempReal >= 108 || s.bearingWear >= 99 || s.vibReal >= 9.2)) {
      s.breakdown = true;
      s.breakdowns += 1;
      s.interlockTrip = true;
      log.add(s.tick, 'ALARM', `КАТАСТРОФИЧЕСКИЙ ОТКАЗ ШПИНДЕЛЯ (T=${s.tempReal.toFixed(1)}°C, износ=${s.bearingWear.toFixed(0)}%)! Требуется ТО.`);
    }

    // Production progress (parts machined proportional to RPM * feed)
    if (s.rpmActual > 1200 && !s.breakdown) {
      s.parts += (s.rpmActual / 7500) * s.feedScale * 0.14;
      // Cutting sparks visual
      if (s.rng() < 0.65) {
        s.sparks.push({
          vx: (s.rng() - 0.2) * 5,
          vy: -1 - s.rng() * 3.5,
          life: 1.0
        });
      }
    }
    s.sparks.forEach((sp) => { sp.life -= 0.25; });
    s.sparks = s.sparks.filter((sp) => sp.life > 0);

    // Record history & chart
    const point = {
      tick: s.tick,
      tempReal: Number(s.tempSens.toFixed(1)),
      tempTwin: Number(s.tempTwin.toFixed(1)),
      vib: Number(s.vibSens.toFixed(2)),
      wear: Number(s.bearingWear.toFixed(1))
    };
    s.history.push(point);
    chart.push(point);
  }

  /* ---------- Split Physical + Virtual Digital Twin Canvas ---------- */
  function drawStage() {
    const { ctx, w, h } = prepareCanvas(els.canvas);
    const isLight = getTheme() === 'light';
    const s = state;

    ctx.clearRect(0, 0, w, h);

    const textCol = cssVar('--text') || '#e6eef9';
    const mutedCol = cssVar('--text-muted') || '#8ea4c2';
    const borderCol = cssVar('--border-strong') || '#31496b';
    const cyan = cssVar('--cyan') || '#22d3ee';
    const green = cssVar('--green') || '#10b981';
    const amber = cssVar('--amber') || '#f59e0b';
    const red = cssVar('--red') || '#f43f5e';
    const violet = cssVar('--violet') || '#a78bfa';

    const midX = Math.floor(w * 0.45);
    const rx = midX + 38;

    // Divider line & sync badge
    ctx.save();
    ctx.strokeStyle = borderCol;
    ctx.setLineDash([5, 5]);
    ctx.beginPath();
    ctx.moveTo(midX, 18);
    ctx.lineTo(midX, h - 18);
    ctx.stroke();
    ctx.restore();

    // Section headers
    ctx.font = '700 11px ' + (cssVar('--font-mono') || 'monospace');
    ctx.fillStyle = cyan;
    ctx.textAlign = 'left';
    ctx.fillText('ФИЗИЧЕСКИЙ АКТИВ (ЧПУ ШПИНДЕЛЬ)', 18, 24);
    ctx.fillStyle = violet;
    ctx.fillText('ВИРТУАЛЬНАЯ МОДЕЛЬ (ЦИФРОВОЙ ДВОЙНИК)', rx, 24);

    // ===== LEFT SIDE: PHYSICAL CNC SPINDLE =====
    const cx = Math.floor(midX * 0.48);
    const vibAmp = s.rpmActual > 200 ? Math.min(4.5, (s.vibReal - 0.6) * 0.65) : 0;
    const jx = vibAmp > 0 ? Math.sin(s.tick * 2.7) * vibAmp : 0;

    // CNC Gantry Frame
    ctx.fillStyle = isLight ? '#cbd5e1' : '#1b283b';
    ctx.strokeStyle = borderCol;
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.roundRect(cx - 80, 44, 160, 26, 6);
    ctx.fill();
    ctx.stroke();

    // Spindle Housing with thermal glow
    const heatNorm = clamp((s.tempReal - 35) / 62, 0, 1);
    const housingCol = heatNorm > 0.72 ? red : (heatNorm > 0.4 ? amber : cyan);
    ctx.save();
    ctx.fillStyle = isLight ? '#e2e8f0' : '#162438';
    ctx.strokeStyle = housingCol;
    ctx.lineWidth = 2.4;
    if (heatNorm > 0.35) {
      ctx.shadowColor = housingCol;
      ctx.shadowBlur = 18 * heatNorm;
    }
    ctx.beginPath();
    ctx.roundRect(cx - 44 + jx, 70, 88, 108, 10);
    ctx.fill();
    ctx.stroke();
    ctx.restore();

    // Bearing heat band inside housing
    const grad = ctx.createLinearGradient(cx - 40, 130, cx + 40, 130);
    grad.addColorStop(0, 'transparent');
    grad.addColorStop(0.5, heatNorm > 0.7 ? 'rgba(244,63,94,0.45)' : (heatNorm > 0.4 ? 'rgba(245,158,11,0.38)' : 'rgba(34,211,238,0.22)'));
    grad.addColorStop(1, 'transparent');
    ctx.fillStyle = grad;
    ctx.fillRect(cx - 40 + jx, 128, 80, 34);

    // Spindle housing label
    ctx.fillStyle = textCol;
    ctx.font = '700 11px ' + (cssVar('--font-mono') || 'monospace');
    ctx.textAlign = 'center';
    ctx.fillText(`${Math.round(s.rpmActual)} RPM`, cx + jx, 98);
    ctx.fillStyle = housingCol;
    ctx.font = '700 12px ' + (cssVar('--font-mono') || 'monospace');
    ctx.fillText(`${s.tempReal.toFixed(1)} °C`, cx + jx, 150);

    // Rotating Spindle Chuck & Endmill Cutter
    const chuckY = 178;
    ctx.fillStyle = isLight ? '#475569' : '#334155';
    ctx.fillRect(cx - 22 + jx, chuckY, 44, 24);
    // Rotating flute stripe on chuck
    const stripeOff = Math.sin(s.spindleAngle) * 14;
    ctx.strokeStyle = cyan;
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    ctx.moveTo(cx + stripeOff + jx, chuckY + 2);
    ctx.lineTo(cx + stripeOff + jx, chuckY + 22);
    ctx.stroke();

    // Cutting Tool Shaft
    ctx.fillStyle = '#94a3b8';
    ctx.fillRect(cx - 8 + jx, chuckY + 24, 16, 46);
    // Helical flute lines
    ctx.strokeStyle = isLight ? '#1e293b' : '#0f172a';
    ctx.lineWidth = 1.6;
    for (let i = 0; i < 4; i++) {
      const fy = chuckY + 30 + ((i * 10 + (s.spindleAngle * 8) % 10) % 38);
      ctx.beginPath();
      ctx.moveTo(cx - 8 + jx, fy);
      ctx.lineTo(cx + 8 + jx, fy + 5);
      ctx.stroke();
    }

    // Workpiece & Machining Table
    const tableY = 268;
    ctx.fillStyle = isLight ? '#94a3b8' : '#25354c';
    ctx.strokeStyle = borderCol;
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.roundRect(cx - 72, tableY - 22, 144, 26, 4);
    ctx.fill();
    ctx.stroke();
    // Cut groove
    ctx.fillStyle = isLight ? '#cbd5e1' : '#0f1826';
    ctx.fillRect(cx - 12, tableY - 22, 24, 8);

    // T-slot table base
    ctx.fillStyle = isLight ? '#64748b' : '#182436';
    ctx.fillRect(cx - 102, tableY + 4, 204, 22);

    // Coolant Nozzle (left of cutter)
    const nozX = cx - 86;
    const nozY = 205;
    ctx.strokeStyle = s.coolantEff < 0.7 ? amber : cyan;
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.moveTo(nozX - 18, nozY - 14);
    ctx.lineTo(nozX, nozY);
    ctx.lineTo(nozX + 24, nozY + 14);
    ctx.stroke();

    // Coolant spray stream
    const actualFlow = (s.coolantCmd / 100) * s.coolantEff;
    if (actualFlow > 0.1 && !s.breakdown) {
      ctx.save();
      ctx.strokeStyle = s.coolantEff < 0.7 ? amber : cyan;
      ctx.globalAlpha = 0.35 + actualFlow * 0.55;
      ctx.lineWidth = 1.5 + actualFlow * 2;
      ctx.setLineDash([4, 4]);
      for (let i = -1; i <= 1; i++) {
        ctx.beginPath();
        ctx.moveTo(nozX + 24, nozY + 14);
        ctx.lineTo(cx - 8, tableY - 20 + i * 5);
        ctx.stroke();
      }
      ctx.restore();
    }

    ctx.fillStyle = s.coolantEff < 0.7 ? amber : mutedCol;
    ctx.font = '10px ' + (cssVar('--font-mono') || 'monospace');
    ctx.textAlign = 'left';
    ctx.fillText(s.coolantEff < 0.7 ? 'СОЖ ЗАСОР!' : `СОЖ ${Math.round(s.coolantCmd)}%`, 18, nozY - 22);

    // Cutting sparks
    for (const sp of s.sparks) {
      ctx.fillStyle = amber;
      ctx.globalAlpha = sp.life;
      ctx.beginPath();
      ctx.arc(cx + 10 + sp.vx * (1.2 - sp.life) * 8, tableY - 20 + sp.vy * (1.2 - sp.life) * 8, 2.3, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;

    // Sensor callouts on left side
    ctx.fillStyle = mutedCol;
    ctx.font = '10px ' + (cssVar('--font-mono') || 'monospace');
    ctx.textAlign = 'left';
    ctx.fillText(`Термопара: ${s.tempSens.toFixed(1)}°C${s.sensorDrift > 0 ? ' (+дрейф)' : ''}`, 18, h - 38);
    ctx.fillText(`Акселером.: ${s.vibSens.toFixed(2)} мм/с · Ток: ${s.currSens.toFixed(1)} А`, 18, h - 20);

    // Sync Bridge Pill at center
    ctx.fillStyle = isLight ? '#ffffff' : '#132135';
    ctx.strokeStyle = violet;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.roundRect(midX - 28, 152, 56, 34, 17);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = violet;
    ctx.font = '700 10px ' + (cssVar('--font-mono') || 'monospace');
    ctx.textAlign = 'center';
    ctx.fillText('⇄ SYNC', midX, 168);
    ctx.fillStyle = mutedCol;
    ctx.font = '9px ' + (cssVar('--font-mono') || 'monospace');
    ctx.fillText('10 Гц', midX, 180);

    // ===== RIGHT SIDE: VIRTUAL DIGITAL TWIN & RESIDUAL MONITOR =====
    const rw = Math.max(140, w - rx - 18);

    // Top-right: Wireframe Twin Reference Box + RUL Gauge
    const twinBoxW = Math.max(90, Math.min(rw - 76, Math.floor(rw * 0.50)));
    ctx.fillStyle = isLight ? 'rgba(124,58,237,0.06)' : 'rgba(167,139,250,0.08)';
    ctx.strokeStyle = violet;
    ctx.lineWidth = 1.4;
    ctx.setLineDash([4, 3]);
    ctx.beginPath();
    ctx.roundRect(rx, 44, twinBoxW, 118, 8);
    ctx.fill();
    ctx.stroke();
    ctx.setLineDash([]);

    ctx.fillStyle = violet;
    ctx.font = '700 10px ' + (cssVar('--font-mono') || 'monospace');
    ctx.textAlign = 'left';
    ctx.fillText('ЭТАЛОННЫЙ ПРОГНОЗ', rx + 10, 62);
    ctx.fillStyle = textCol;
    ctx.font = '12px ' + (cssVar('--font-mono') || 'monospace');
    ctx.fillText(`T_twin : ${s.tempTwin.toFixed(1)} °C`, rx + 10, 86);
    ctx.fillText(`V_twin : ${s.vibTwin.toFixed(2)} мм/с`, rx + 10, 108);
    ctx.fillText(`I_twin : ${s.currTwin.toFixed(1)} А`, rx + 10, 130);
    ctx.fillStyle = mutedCol;
    ctx.font = '10px ' + (cssVar('--font-mono') || 'monospace');
    ctx.fillText(`СОЖ эфф: 100% (норм.)`, rx + 10, 150);

    // RUL Circular Health Gauge (top far right)
    const gCx = rx + twinBoxW + Math.floor((rw - twinBoxW) / 2);
    const gCy = 103;
    const gRad = Math.max(16, Math.min(46, Math.floor((rw - twinBoxW) / 2) - 10));
    const rul = clamp(100 - s.bearingWear, 0, 100);
    const rulCol = rul < 30 ? red : (rul < 65 ? amber : green);

    ctx.beginPath();
    ctx.arc(gCx, gCy, gRad, 0, Math.PI * 2);
    ctx.strokeStyle = isLight ? '#cbd5e1' : '#1f3049';
    ctx.lineWidth = 8;
    ctx.stroke();

    ctx.beginPath();
    ctx.arc(gCx, gCy, gRad, -Math.PI / 2, -Math.PI / 2 + (Math.PI * 2) * (rul / 100));
    ctx.strokeStyle = rulCol;
    ctx.lineWidth = 8;
    ctx.lineCap = 'round';
    ctx.stroke();
    ctx.lineCap = 'butt';

    ctx.fillStyle = textCol;
    ctx.font = '700 16px ' + (cssVar('--font-mono') || 'monospace');
    ctx.textAlign = 'center';
    ctx.fillText(`${Math.round(rul)}%`, gCx, gCy + 2);
    ctx.fillStyle = mutedCol;
    ctx.font = '10px ' + (cssVar('--font-mono') || 'monospace');
    ctx.fillText('RUL', gCx, gCy + 18);

    // Bottom-right: Live Residual Vector Bars (|Real - Twin|)
    const barTop = 182;
    ctx.fillStyle = textCol;
    ctx.font = '700 11px ' + (cssVar('--font-mono') || 'monospace');
    ctx.textAlign = 'left';
    ctx.fillText('ВЕКТОР НЕВЯЗОК (|ФАКТ − ДВОЙНИК|)', rx, barTop);

    const bars = [
      { label: 'ΔT Температура', val: `${s.resT >= 0 ? '+' : ''}${s.resT.toFixed(1)} °C`, pct: clamp(Math.abs(s.resT) / 24, 0, 1), col: Math.abs(s.resT) > 8 ? red : (Math.abs(s.resT) > 4 ? amber : cyan) },
      { label: 'ΔV Вибрация',    val: `+${s.resV.toFixed(2)} мм/с`, pct: clamp(s.resV / 4.0, 0, 1), col: s.resV > 2.2 ? red : (s.resV > 1.0 ? amber : green) },
      { label: 'ΔI Ток привода', val: `+${s.resI.toFixed(1)} А`,    pct: clamp(s.resI / 6.0, 0, 1), col: s.resI > 3.2 ? red : (s.resI > 1.5 ? amber : violet) }
    ];

    bars.forEach((b, idx) => {
      const by = barTop + 18 + idx * 42;
      ctx.fillStyle = mutedCol;
      ctx.font = '11px ' + (cssVar('--font-mono') || 'monospace');
      ctx.textAlign = 'left';
      ctx.fillText(b.label, rx, by);
      ctx.fillStyle = b.col;
      ctx.textAlign = 'right';
      ctx.fillText(b.val, rx + rw, by);

      ctx.fillStyle = isLight ? '#e2e8f0' : '#18263a';
      ctx.beginPath();
      ctx.roundRect(rx, by + 7, rw, 12, 6);
      ctx.fill();

      ctx.fillStyle = b.col;
      ctx.beginPath();
      ctx.roundRect(rx, by + 7, Math.max(4, rw * b.pct), 12, 6);
      ctx.fill();
    });

    // Diagnosis footer strip inside right panel
    const diagCol = s.diagLevel === 'red' ? red : (s.diagLevel === 'amber' ? amber : green);
    ctx.fillStyle = s.diagLevel === 'red' ? 'rgba(244,63,94,0.14)' : (s.diagLevel === 'amber' ? 'rgba(245,158,11,0.14)' : 'rgba(16,185,129,0.12)');
    ctx.strokeStyle = diagCol;
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.roundRect(rx, h - 48, rw, 34, 7);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = diagCol;
    ctx.font = '700 11.5px ' + (cssVar('--font-mono') || 'monospace');
    ctx.textAlign = 'center';
    ctx.fillText(`ДИАГНОЗ: ${s.diagnosis} · НЕВЯЗКА ${s.anomalyScore}%`, rx + rw / 2, h - 27);
  }

  function renderUI() {
    const s = state;
    const kpi = computeKPIs();
    const rul = clamp(100 - s.bearingWear, 0, 100);

    els.tickBadge.textContent = `Такт: ${s.tick} · Деталей: ${s.parts.toFixed(1)}`;

    let pillCls = running ? 'pill pill-green pulse' : 'pill pill-cyan';
    let pillTxt = running ? 'В РАБОТЕ' : 'ПАУЗА';
    if (s.breakdown) { pillCls = 'pill pill-red pulse'; pillTxt = 'АВАРИЯ'; }
    else if (s.interlockTrip) { pillCls = 'pill pill-amber pulse'; pillTxt = 'БЛОКИРОВКА'; }
    else if (s.diagLevel !== 'green') { pillCls = 'pill pill-amber pulse'; pillTxt = 'АНОМАЛИЯ'; }
    els.statusPill.className = pillCls;
    els.statusPill.innerHTML = `<span class="pill-dot"></span><span>${pillTxt}</span>`;

    els.diagPill.className = 'pill ' + (s.diagLevel === 'red' ? 'pill-red pulse' : (s.diagLevel === 'amber' ? 'pill-amber pulse' : 'pill-green'));
    els.diagPill.innerHTML = `<span class="pill-dot"></span>ДИАГНОЗ: ${s.diagnosis}`;

    els.twinSyncInfo.textContent = `Синхронизация: ${Math.max(0, 100 - s.anomalyScore)}% · Выпущено: ${s.parts.toFixed(1)} дет.`;
    els.twinRefSummary.textContent = `Эталон T_twin: ${s.tempTwin.toFixed(1)}°C · V_twin: ${s.vibTwin.toFixed(2)} мм/с`;

    // Sensors
    els.valRpm.textContent = Math.round(s.rpmActual);
    els.subRpm.textContent = `Уставка: ${cfg.targetRpm} об/м`;

    els.valTemp.textContent = s.tempSens.toFixed(1);
    els.subTemp.textContent = `ΔT: ${s.resT >= 0 ? '+' : ''}${s.resT.toFixed(1)} °C`;
    els.tileTemp.className = 'metric-tile' + (s.tempSens >= cfg.tempAlarm ? ' alarm' : (Math.abs(s.resT) > 7 ? ' warn' : ''));

    els.valVib.textContent = s.vibSens.toFixed(2);
    els.subVib.textContent = `ΔV: +${s.resV.toFixed(2)} мм/с`;
    els.tileVib.className = 'metric-tile' + (s.vibSens >= 6.0 ? ' alarm' : (s.resV > 1.2 ? ' warn' : ''));

    els.valCurr.textContent = s.currSens.toFixed(1);
    els.subCurr.textContent = `ΔI: +${s.resI.toFixed(1)} А`;

    els.valAnomaly.textContent = s.anomalyScore;
    els.tileAnomaly.className = 'metric-tile' + (s.anomalyScore >= 55 ? ' alarm' : (s.anomalyScore >= 28 ? ' warn' : ''));

    els.valRul.textContent = Math.round(rul);
    els.subRul.textContent = `Износ подшипника: ${s.bearingWear.toFixed(1)}%`;
    els.tileRul.className = 'metric-tile' + (rul < 30 ? ' alarm' : (rul < 65 ? ' warn' : ''));

    // Actuators
    const powerKw = (s.currReal * 0.38).toFixed(2);
    els.powerMeta.textContent = `Мощность шпинделя: ${powerKw} кВт`;

    const rpmPct = Math.round((s.rpmActual / 11000) * 100);
    els.actSpindle.textContent = `${Math.round(s.rpmActual)} об/мин · ${rpmPct}%`;
    els.ledSpindle.className = 'led' + (s.breakdown ? ' on-red' : (s.rpmActual > 300 ? ' on-green' : ''));

    els.actCoolant.textContent = `Клапан ${Math.round(s.coolantCmd)}% · Эфф. ${Math.round(s.coolantEff * 100)}%`;
    els.ledCoolant.className = 'led' + (s.coolantEff < 0.7 ? ' on-amber' : (s.coolantCmd > 20 ? ' on-cyan' : ''));

    els.actFeed.textContent = `Подача: ${Math.round(s.feedScale * 100)}%${s.feedScale < 0.95 ? ' (Derating)' : ''}`;
    els.ledFeed.className = 'led' + (s.feedScale === 0 ? ' on-red' : (s.feedScale < 0.95 ? ' on-amber' : ' on-green'));

    els.actInterlock.textContent = s.interlockTrip ? 'СРАБОТАЛА ЗАЩИТА' : 'Разрешение работы';
    els.ledInterlock.className = 'led' + (s.interlockTrip ? ' on-red' : ' on-green');

    // Loop strip live status
    els.loopPlant.textContent = `${Math.round(s.rpmActual)} об/м · RUL: ${Math.round(rul)}%`;
    els.loopSensors.textContent = `T: ${s.tempSens.toFixed(1)}°C · ΔT: ${s.resT.toFixed(1)}°C`;
    els.loopCtrl.textContent = cfg.auto ? els.selAlgo.options[els.selAlgo.selectedIndex].text.split(' ')[0] : 'РУЧНОЙ';
    els.loopAct.textContent = `СОЖ: ${Math.round(s.coolantCmd)}% · Подача: ${Math.round(s.feedScale * 100)}%`;
    els.loopSim.textContent = `Деталей: ${s.parts.toFixed(1)} · Аварий: ${s.breakdowns}`;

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
    const ms = Math.round(220 / speedMult);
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
      exportCSV(`digital_twin_${cfg.algo}_${cfg.scenario}.csv`, state.history);
    });

    els.btnMaint.addEventListener('click', () => {
      state.bearingWear = 0;
      state.coolantEff = 1.0;
      state.sensorDrift = 0;
      state.breakdown = false;
      state.interlockTrip = false;
      state.tempReal = Math.min(state.tempReal, 40);
      state.tempTwin = state.tempReal;
      log.add(state.tick, 'CTRL', 'Проведено плановое ТО: заменены подшипники, промыт канал СОЖ, откалибрована термопара.');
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
      if (state.tick >= 40) {
        const map = { twin_predictive: 'По Двойнику', pid_reactive: 'ПИД реактив.', open_loop: 'Открытый' };
        baseline = { name: map[cfg.algo] || cfg.algo, tick: state.tick, metrics: computeKPIs() };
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
      log.add(state.tick, 'CTRL', cfg.auto ? 'Переключение на автоматический контур.' : 'Включено ручное задание шпинделя и СОЖ.');
      renderUI();
    });

    els.rngTargetRpm.addEventListener('input', () => {
      cfg.targetRpm = Number(els.rngTargetRpm.value);
      els.lblTargetRpm.textContent = cfg.targetRpm + ' об/м';
    });

    els.rngLoad.addEventListener('input', () => {
      cfg.load = Number(els.rngLoad.value);
      els.lblLoad.textContent = cfg.load + ' %';
    });

    els.rngTempAlarm.addEventListener('input', () => {
      cfg.tempAlarm = Number(els.rngTempAlarm.value);
      els.lblTempAlarm.textContent = cfg.tempAlarm + ' °C';
      chart.opts.thresholds[0].value = cfg.tempAlarm;
      chart.draw();
    });

    els.rngManRpm.addEventListener('input', () => {
      manual.rpm = Number(els.rngManRpm.value);
      els.lblManRpm.textContent = manual.rpm + ' об/м';
    });

    els.rngManCool.addEventListener('input', () => {
      manual.coolant = Number(els.rngManCool.value);
      els.lblManCool.textContent = manual.coolant + ' %';
    });

    els.selScenario.addEventListener('change', () => {
      cfg.scenario = els.selScenario.value;
      const sc = SCENARIOS[cfg.scenario];
      cfg.load = sc.load;
      els.rngLoad.value = cfg.load;
      els.lblLoad.textContent = cfg.load + ' %';
      resetSimulation(true);
    });

    // Live Fault Injection Buttons
    els.btnInjClog.addEventListener('click', () => {
      state.coolantEff = 0.35;
      log.add(state.tick, 'WARN', 'Впрыск дефекта: засор канала СОЖ (отвод тепла снижен на 65%).');
      renderAll();
    });
    els.btnInjBear.addEventListener('click', () => {
      state.bearingWear = clamp(state.bearingWear + 38, 0, 95);
      log.add(state.tick, 'ALARM', `Впрыск дефекта: повреждение сепаратора подшипника (износ ${state.bearingWear.toFixed(0)}%).`);
      renderAll();
    });
    els.btnInjDrift.addEventListener('click', () => {
      state.sensorDrift = state.sensorDrift > 0 ? 0 : 18;
      log.add(state.tick, 'WARN', state.sensorDrift > 0 ? 'Впрыск дефекта: дрейф термопары +18 °C.' : 'Калибровка термопары восстановлена.');
      renderAll();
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
    leftRange: [20, 120],
    rightRange: [0, 10],
    series: [
      { key: 'tempReal', label: 'T факт (датч.)', color: '#f59e0b', fill: 'rgba(245,158,11,0.08)', unit: '°C', axis: 'left' },
      { key: 'tempTwin', label: 'T двойника',     color: '#a78bfa', dashed: true, width: 2.2, unit: '°C', axis: 'left' },
      { key: 'vib',      label: 'Вибрация RMS',   color: '#22d3ee', unit: 'мм/с', axis: 'right' }
    ],
    thresholds: [
      { value: cfg.tempAlarm, label: 'Тревога T°', color: '#f43f5e', axis: 'left' }
    ]
  });

  bindEvents();
  resetSimulation(false);
})();
