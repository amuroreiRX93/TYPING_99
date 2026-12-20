/* TYPING 99 - BGM / 効果音エンジン
   音源は外部素材を使わず、Web Audio API で全て自作シンセサイズする
   （ライセンス上の制約なしにゲームへ組み込み・公開できる）。
   BGMは場面ごとの楽曲定義をステップシーケンサーで演奏し、
   切り替え時は2デッキのクロスフェードで自然につなぐ。
   ブラウザの自動再生制限に対応し、最初のユーザー操作で初期化・再開する。 */
(function (global) {
  "use strict";
  var T99 = global.T99 = global.T99 || {};

  /* ===== 楽曲定義 =====
     root: ルート音のMIDIノート / chords: 小節ごとのコード（ルートからの半音）
     scale: アルペジオ用スケール / bass: 16分音符16ステップのベースパターン
       （数値はコードルートからの半音、nullは休符）
     arp: アルペジオの音程インデックス列 / drums: 0=なし 1=キック 2=ハット 3=スネア */
  var TRACKS = {
    title: { /* 穏やかなメジャー進行 */
      bpm: 92, root: 57, chords: [0, -3, 5, 7], minor: false,
      bass: [0, null, null, null, 7, null, null, null, 0, null, null, null, 7, null, 12, null],
      arp: [0, 2, 4, 7, 4, 2, 4, 7], arpEvery: 2, pad: true, drums: false,
      leadWave: "triangle", bassWave: "sine", volume: 0.5
    },
    early: { /* 軽快な序盤 */
      bpm: 122, root: 45, chords: [0, 0, -4, -2], minor: true,
      bass: [0, null, 0, null, 12, null, 0, null, 0, null, 0, null, 10, null, 12, null],
      arp: [0, 3, 7, 12, 10, 7, 3, 7], arpEvery: 2, pad: false, drums: true, hatRate: 2,
      leadWave: "square", bassWave: "triangle", volume: 0.55
    },
    mid: { /* 推進力のある中盤 */
      bpm: 134, root: 43, chords: [0, -2, 3, -4], minor: true,
      bass: [0, 0, null, 0, 12, null, 0, null, 0, 0, null, 0, 15, null, 12, 10],
      arp: [0, 7, 3, 12, 7, 10, 12, 15], arpEvery: 1, pad: false, drums: true, hatRate: 1,
      leadWave: "sawtooth", bassWave: "sawtooth", volume: 0.5
    },
    late: { /* 緊張感のある終盤 */
      bpm: 146, root: 41, chords: [0, 0, 1, -2], minor: true,
      bass: [0, 0, 12, 0, 0, 12, 0, 13, 0, 0, 12, 0, 15, 13, 12, 10],
      arp: [12, 10, 7, 10, 12, 15, 13, 12], arpEvery: 1, pad: true, drums: true, hatRate: 1,
      leadWave: "sawtooth", bassWave: "sawtooth", volume: 0.52
    },
    final10: { /* 残り10人：疾走感 */
      bpm: 156, root: 44, chords: [0, 3, -2, 1], minor: true,
      bass: [0, 12, 0, 12, 0, 12, 13, 12, 0, 12, 0, 12, 15, 13, 12, 10],
      arp: [0, 12, 7, 15, 12, 10, 13, 12], arpEvery: 1, pad: true, drums: true, hatRate: 1,
      leadWave: "square", bassWave: "sawtooth", volume: 0.55
    },
    final2: { /* 残り2人：一騎打ちの緊迫 */
      bpm: 168, root: 40, chords: [0, 0, 6, 0], minor: true,
      bass: [0, 0, 0, 12, 0, 0, 13, 12, 0, 0, 0, 12, 18, 15, 13, 12],
      arp: [12, 13, 12, 10, 12, 18, 15, 13], arpEvery: 1, pad: true, drums: true, hatRate: 1,
      leadWave: "sawtooth", bassWave: "sawtooth", volume: 0.58
    },
    win: { /* 優勝：明るいファンファーレ進行 */
      bpm: 116, root: 60, chords: [0, 5, 7, 0], minor: false,
      bass: [0, null, 7, null, 12, null, 7, null, 0, null, 7, null, 12, null, 16, null],
      arp: [0, 4, 7, 12, 16, 12, 7, 4], arpEvery: 1, pad: true, drums: true, hatRate: 2,
      leadWave: "triangle", bassWave: "triangle", volume: 0.55
    },
    lose: { /* 敗北：静かなマイナー */
      bpm: 72, root: 52, chords: [0, -4, -2, -5], minor: true,
      bass: [0, null, null, null, null, null, 7, null, 0, null, null, null, null, null, 3, null],
      arp: [12, 10, 7, 3, 7, 10], arpEvery: 4, pad: true, drums: false,
      leadWave: "sine", bassWave: "sine", volume: 0.45
    }
  };

  var ctx = null;
  var masterGain = null, bgmGain = null, seGain = null, analyser = null;
  var noiseBuffer = null;
  var settings = { bgmVolume: 0.7, seVolume: 0.8, muted: false };
  var currentScene = null;      /* 現在の場面名（title/early/...） */
  var decks = [];               /* 演奏中デッキ（クロスフェード中は2つ） */
  var schedulerTimer = null;
  var seLastPlayed = {};
  var sePlayCount = 0, lastSeName = null;

  function midiToFreq(midi) { return 440 * Math.pow(2, (midi - 69) / 12); }

  function ensureContext() {
    if (ctx) return true;
    var AC = global.AudioContext || global.webkitAudioContext;
    if (!AC) return false;
    ctx = new AC();
    masterGain = ctx.createGain();
    analyser = ctx.createAnalyser();
    analyser.fftSize = 512;
    masterGain.connect(analyser);
    analyser.connect(ctx.destination);
    bgmGain = ctx.createGain();
    seGain = ctx.createGain();
    bgmGain.connect(masterGain);
    seGain.connect(masterGain);
    var len = ctx.sampleRate;
    noiseBuffer = ctx.createBuffer(1, len, ctx.sampleRate);
    var data = noiseBuffer.getChannelData(0);
    for (var i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
    applyVolumes();
    return true;
  }

  function applyVolumes() {
    if (!ctx) return;
    var t = ctx.currentTime;
    masterGain.gain.setTargetAtTime(settings.muted ? 0 : 0.9, t, 0.03);
    bgmGain.gain.setTargetAtTime(settings.bgmVolume, t, 0.03);
    seGain.gain.setTargetAtTime(settings.seVolume, t, 0.03);
  }

  /* ===== 音色合成 ===== */
  function tone(dest, freq, time, dur, type, gain, filterFreq) {
    var osc = ctx.createOscillator();
    var g = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, time);
    g.gain.setValueAtTime(0, time);
    g.gain.linearRampToValueAtTime(gain, time + 0.008);
    g.gain.exponentialRampToValueAtTime(0.0001, time + dur);
    if (filterFreq) {
      var filter = ctx.createBiquadFilter();
      filter.type = "lowpass";
      filter.frequency.value = filterFreq;
      osc.connect(filter); filter.connect(g);
    } else {
      osc.connect(g);
    }
    g.connect(dest);
    osc.start(time);
    osc.stop(time + dur + 0.05);
    return osc;
  }

  function noise(dest, time, dur, gain, filterType, filterFreq, sweepTo) {
    var src = ctx.createBufferSource();
    src.buffer = noiseBuffer;
    src.loop = true;
    var filter = ctx.createBiquadFilter();
    filter.type = filterType;
    filter.frequency.setValueAtTime(filterFreq, time);
    if (sweepTo) filter.frequency.exponentialRampToValueAtTime(sweepTo, time + dur);
    var g = ctx.createGain();
    g.gain.setValueAtTime(gain, time);
    g.gain.exponentialRampToValueAtTime(0.0001, time + dur);
    src.connect(filter); filter.connect(g); g.connect(dest);
    src.start(time, Math.random());
    src.stop(time + dur + 0.05);
  }

  function kick(dest, time, gain) {
    var osc = ctx.createOscillator();
    var g = ctx.createGain();
    osc.type = "sine";
    osc.frequency.setValueAtTime(150, time);
    osc.frequency.exponentialRampToValueAtTime(45, time + 0.12);
    g.gain.setValueAtTime(gain, time);
    g.gain.exponentialRampToValueAtTime(0.0001, time + 0.16);
    osc.connect(g); g.connect(dest);
    osc.start(time); osc.stop(time + 0.2);
  }

  /* ===== BGMシーケンサー ===== */
  function scheduleStep(deck, step, time) {
    var track = deck.track;
    var bar = Math.floor(step / 16);
    var stepInBar = step % 16;
    var chord = track.chords[bar % track.chords.length];
    var root = track.root + chord;
    var stepDur = 60 / track.bpm / 4;
    var dest = deck.gain;

    /* パッド（小節頭でコードを伸ばす） */
    if (track.pad && stepInBar === 0) {
      var third = track.minor ? 3 : 4;
      [12, 12 + third, 19].forEach(function (offset) {
        tone(dest, midiToFreq(root + offset), time, stepDur * 16, "triangle", 0.045, 1800);
      });
    }
    /* ベース */
    var bassNote = track.bass[stepInBar];
    if (bassNote !== null && bassNote !== undefined) {
      tone(dest, midiToFreq(root + bassNote), time, stepDur * 0.95,
        track.bassWave, 0.16, 900);
    }
    /* アルペジオ／リード */
    if (step % track.arpEvery === 0) {
      var arpIndex = Math.floor(step / track.arpEvery) % track.arp.length;
      var arpNote = track.arp[arpIndex];
      tone(dest, midiToFreq(root + 24 + arpNote), time, stepDur * track.arpEvery * 1.6,
        track.leadWave, 0.055, 4200);
    }
    /* ドラム */
    if (track.drums) {
      if (stepInBar % 4 === 0) kick(dest, time, 0.5);
      if (stepInBar === 4 || stepInBar === 12) {
        noise(dest, time, 0.11, 0.16, "bandpass", 1800);
      }
      if (stepInBar % track.hatRate === 2 % track.hatRate || track.hatRate === 1) {
        if (stepInBar % 2 === 0 || track.hatRate === 1) {
          noise(dest, time, 0.035, stepInBar % 4 === 2 ? 0.09 : 0.045, "highpass", 7000);
        }
      }
    }
  }

  function schedulerTick() {
    if (!ctx) return;
    var ahead = ctx.currentTime + 0.28;
    decks = decks.filter(function (deck) { return !deck.dead; });
    decks.forEach(function (deck) {
      var stepDur = 60 / deck.track.bpm / 4;
      while (deck.nextTime < ahead) {
        if (deck.stopAt === null || deck.nextTime < deck.stopAt) {
          scheduleStep(deck, deck.step, deck.nextTime);
        }
        deck.step += 1;
        deck.nextTime += stepDur;
      }
      if (deck.stopAt !== null && ctx.currentTime > deck.stopAt + 0.4) {
        deck.dead = true;
        try { deck.gain.disconnect(); } catch (e) { /* 既に切断済み */ }
      }
    });
  }

  function startScheduler() {
    if (schedulerTimer !== null) return;
    schedulerTimer = setInterval(schedulerTick, 90);
  }

  /* 場面BGMへクロスフェードで切り替える */
  function playScene(scene) {
    currentScene = scene;
    if (!ctx || !TRACKS[scene]) return;
    if (decks.some(function (d) { return d.scene === scene && d.stopAt === null; })) return;
    var now = ctx.currentTime;
    var fade = 1.2;
    decks.forEach(function (deck) {
      if (deck.stopAt === null) {
        deck.stopAt = now + fade;
        deck.gain.gain.cancelScheduledValues(now);
        deck.gain.gain.setValueAtTime(deck.gain.gain.value, now);
        deck.gain.gain.linearRampToValueAtTime(0.0001, now + fade);
      }
    });
    var track = TRACKS[scene];
    var gain = ctx.createGain();
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(track.volume, now + fade);
    gain.connect(bgmGain);
    decks.push({
      scene: scene, track: track, gain: gain,
      step: 0, nextTime: now + 0.06, stopAt: null, dead: false
    });
    startScheduler();
  }

  /* ===== 効果音 ===== */
  var SE_MIN_INTERVAL = { key: 34, hurt: 140, attack: 90, miss: 120 };
  function playSe(name, options) {
    options = options || {};
    if (!ctx || settings.muted) return false;
    var nowMs = performance.now();
    var minInterval = SE_MIN_INTERVAL[name] || 0;
    if (minInterval && seLastPlayed[name] && nowMs - seLastPlayed[name] < minInterval) return false;
    seLastPlayed[name] = nowMs;
    sePlayCount += 1;
    lastSeName = name;
    var t = ctx.currentTime + 0.001;
    var dest = seGain;
    switch (name) {
      case "key": { /* 正解入力：短いクリック。コンボで音程が上がる */
        var combo = Math.min(options.combo || 0, 24);
        tone(dest, 880 * Math.pow(2, combo / 24), t, 0.055, "sine", 0.11);
        noise(dest, t, 0.02, 0.03, "highpass", 5000);
        break;
      }
      case "miss": /* ミスタイプ：低いブザー */
        tone(dest, 165, t, 0.2, "sawtooth", 0.14, 700);
        tone(dest, 110, t + 0.02, 0.2, "square", 0.08, 500);
        break;
      case "attack": /* 攻撃：風切り音＋打撃 */
        noise(dest, t, 0.16, 0.2, "bandpass", 2600, 500);
        kick(dest, t + 0.05, 0.35);
        tone(dest, 392, t + 0.03, 0.12, "square", 0.07);
        break;
      case "hurt": /* 被弾：重い衝撃 */
        kick(dest, t, 0.55);
        noise(dest, t, 0.14, 0.16, "lowpass", 900);
        tone(dest, 98, t, 0.22, "triangle", 0.18);
        break;
      case "ko": /* KO：衝撃＋上昇アルペジオ */
        kick(dest, t, 0.6);
        noise(dest, t, 0.3, 0.18, "bandpass", 1200, 300);
        [659, 880, 1175, 1568].forEach(function (f, i) {
          tone(dest, f, t + 0.05 + i * 0.07, 0.22, "square", 0.09);
        });
        break;
      case "paceup": /* ペースアップ：警告アラーム */
        [0, 0.18, 0.36].forEach(function (offset) {
          tone(dest, 988, t + offset, 0.14, "sawtooth", 0.11, 3200);
          tone(dest, 740, t + offset + 0.07, 0.1, "sawtooth", 0.08, 2600);
        });
        break;
      case "strategy": /* 戦略変更：スイープアップ */
        var osc = ctx.createOscillator();
        var g = ctx.createGain();
        osc.type = "sine";
        osc.frequency.setValueAtTime(620, t);
        osc.frequency.exponentialRampToValueAtTime(1240, t + 0.11);
        g.gain.setValueAtTime(0.12, t);
        g.gain.exponentialRampToValueAtTime(0.0001, t + 0.16);
        osc.connect(g); g.connect(dest);
        osc.start(t); osc.stop(t + 0.2);
        break;
      case "count": /* カウントダウン */
        tone(dest, options.go ? 1319 : 659, t, options.go ? 0.32 : 0.14, "square", 0.1);
        break;
      case "win": /* 優勝ファンファーレ */
        [523, 659, 784, 1047, 784, 1047, 1319].forEach(function (f, i) {
          tone(dest, f, t + i * 0.15, 0.42, "triangle", 0.16);
          tone(dest, f / 2, t + i * 0.15, 0.42, "sine", 0.1);
        });
        noise(dest, t + 0.9, 0.5, 0.06, "highpass", 6000);
        break;
      case "lose": /* 敗北：下降フレーズ */
        [392, 370, 349, 311].forEach(function (f, i) {
          tone(dest, f, t + i * 0.24, 0.5, "triangle", 0.15, 1600);
        });
        tone(dest, 98, t + 0.7, 0.9, "sine", 0.14);
        break;
      default:
        return false;
    }
    return true;
  }

  /* ===== 公開API ===== */
  T99.Audio = {
    /* ユーザー操作のタイミングで呼ぶ（自動再生制限対応） */
    unlock: function () {
      if (!ensureContext()) return false;
      if (ctx.state === "suspended") ctx.resume();
      if (currentScene) playScene(currentScene);
      return true;
    },
    setScene: function (scene) {
      if (scene === currentScene && decks.some(function (d) { return d.scene === scene && d.stopAt === null; })) return;
      playScene(scene);
    },
    playSe: playSe,
    setVolumes: function (next) {
      if (typeof next.bgmVolume === "number") settings.bgmVolume = Math.min(1, Math.max(0, next.bgmVolume));
      if (typeof next.seVolume === "number") settings.seVolume = Math.min(1, Math.max(0, next.seVolume));
      if (typeof next.muted === "boolean") settings.muted = next.muted;
      applyVolumes();
    },
    getSettings: function () {
      return { bgmVolume: settings.bgmVolume, seVolume: settings.seVolume, muted: settings.muted };
    },
    /* 動作確認用：現在の再生状態と出力レベル */
    getState: function () {
      var level = 0;
      if (analyser) {
        var buf = new Uint8Array(analyser.fftSize);
        analyser.getByteTimeDomainData(buf);
        var sum = 0;
        for (var i = 0; i < buf.length; i++) {
          var v = (buf[i] - 128) / 128;
          sum += v * v;
        }
        level = Math.sqrt(sum / buf.length);
      }
      return {
        contextState: ctx ? ctx.state : "none",
        scene: currentScene,
        activeDecks: decks.filter(function (d) { return !d.dead; })
          .map(function (d) { return d.scene; }),
        bgmVolume: settings.bgmVolume,
        seVolume: settings.seVolume,
        muted: settings.muted,
        level: level,
        sePlayCount: sePlayCount,
        lastSeName: lastSeName
      };
    },
    TRACK_NAMES: Object.keys(TRACKS)
  };
})(typeof window !== "undefined" ? window : globalThis);
