/* TYPING 99 - CPU対戦エンジン
   プレイヤー1人 + CPU98人の戦闘シミュレーション。
   CPUは各自の入力速度・正確性・戦略を持ち、実際にタイピング進捗を
   積み上げて攻撃する（ランダム脱落ではない）。
   オンライン対戦（online-engine.js）とは処理を分離し、同じインターフェース
   （start / tick / playerAttack / setPlayerTarget / participants 等）を持つ。 */
(function (global) {
  "use strict";
  var T99 = global.T99 = global.T99 || {};

  var MAX_HP = 120;
  var PHASE_TIME = [0, 35, 80, 135];              /* フェーズが上がる経過秒 */
  var PHASE_SPEED = [0.95, 1.12, 1.3, 1.5];       /* CPU攻撃速度倍率（終盤の緊張感は維持） */
  var PHASE_DAMAGE = [0.92, 1.0, 1.1, 1.22];      /* CPU攻撃力倍率（序盤は控えめ、終盤は強化） */
  var CPU_PROMPT_LEN = [[4, 7], [7, 12], [14, 22], [26, 40]]; /* フェーズ別お題文字数 */
  var STRATEGIES = ["random", "counter", "finisher", "strong"];
  /* 難易度はCPU全体の能力分布と攻撃頻度・攻撃力で調整する。
     人間プレイヤーへのヘイト補正は一切かけない。 */
  var LEVEL = {
    easy:   { speed: 0.95, damage: 1.0,  elite: 0.06, advanced: 0.28, accShift: -0.04, cpuHp: 125 },
    normal: { speed: 1.0,  damage: 1.02, elite: 0.08, advanced: 0.32, accShift: -0.02, cpuHp: 130 },
    hard:   { speed: 1.04, damage: 1.04, elite: 0.14, advanced: 0.40, accShift: 0.01, cpuHp: 145 }
  };

  var NAME_BASE = [
    "カイト", "ユウキ", "ソラ", "レン", "ハル", "アオイ", "ユイ", "メイ", "リン", "サクラ",
    "タクミ", "ショウ", "ダイキ", "ケン", "リョウ", "シン", "ユウト", "ハヤト", "ソウタ", "リク",
    "ミオ", "ヒナ", "アカリ", "ユナ", "サラ", "モモ", "ナナ", "ココ", "ルナ", "ヒカリ",
    "ゴウ", "タイガ", "リュウ", "カズ", "マサ", "ノブ", "ヒロ", "アキラ", "ツバサ", "セイヤ",
    "typing王", "キー坊", "打鍵士", "高速指", "ミスタイプ", "コンボ職人", "ローマ字", "かな打ち",
    "ブラインド", "ホームポジ", "エンター", "シフト", "スペース", "バックスペ", "タブキー", "エスケープ"
  ];
  var NAME_SUFFIX = ["", "", "", "07", "_JP", "x", "99", "★", "改", "二世", "Pro", "MAX"];

  function rand(min, max) { return min + Math.random() * (max - min); }
  function randInt(min, max) { return Math.floor(rand(min, max + 1)); }
  function pick(arr) { return arr[Math.floor(Math.random() * arr.length)]; }

  function makeCpuNames(count) {
    var names = [], used = {};
    var guard = 0;
    while (names.length < count && guard++ < 5000) {
      var name = pick(NAME_BASE) + pick(NAME_SUFFIX);
      if (used[name]) continue;
      used[name] = true;
      names.push(name);
    }
    while (names.length < count) names.push("CPU-" + (names.length + 1));
    return names;
  }

  function makeCpu(id, name, level) {
    var roll = Math.random();
    var speed, accuracy;
    if (roll < level.elite)                   { speed = rand(3.6, 4.8); accuracy = rand(0.93, 0.99); } /* エリート */
    else if (roll < level.elite + level.advanced) { speed = rand(2.6, 3.6); accuracy = rand(0.88, 0.96); } /* 上級 */
    else                                      { speed = rand(1.5, 2.6); accuracy = rand(0.80, 0.93); } /* 一般 */
    accuracy = Math.min(0.995, Math.max(0.7, accuracy + level.accShift));
    var strategyRoll = Math.random();
    var strategy = strategyRoll < 0.71 ? "random"
      : strategyRoll < 0.76 ? "counter"
      : strategyRoll < 0.92 ? "finisher" : "strong";
    return {
      id: id, name: name, isPlayer: false,
      hp: level.cpuHp, maxHp: level.cpuHp, alive: true, rank: null,
      ko: 0, combo: 0, maxCombo: 0,
      speed: speed * level.speed, accuracy: accuracy,
      baseStrategy: strategy, strategy: strategy,
      progress: rand(0, 3), promptLen: randInt(CPU_PROMPT_LEN[0][0], CPU_PROMPT_LEN[0][1]),
      tempo: rand(0.85, 1.18), tempoTimer: rand(2, 5),
      intentTimer: rand(0.2, 1.5), currentTargetId: null,
      lastAttackerId: null, recentAttackers: {}
    };
  }

  function CpuMatch(options) {
    options = options || {};
    this.onEvent = options.onEvent || function () {};
    this.level = LEVEL[options.cpuLevel] || LEVEL.normal;
    this.elapsed = 0;
    this.phase = 0;
    this.running = false;
    this.finished = false;
    this.winnerId = null;

    var player = {
      id: 0, name: options.playerName || "YOU", isPlayer: true,
      hp: MAX_HP + 30, maxHp: MAX_HP + 30, alive: true, rank: null, /* プレイヤーはHPにハンデがある */
      ko: 0, combo: 0, maxCombo: 0,
      speed: 2.4, accuracy: 1,               /* speed は実測値で随時更新される */
      baseStrategy: "random", strategy: "random",
      currentTargetId: null, manualTargetId: null,
      lastAttackerId: null, recentAttackers: {}
    };
    this.participants = [player];
    var names = makeCpuNames(98);
    for (var i = 0; i < 98; i++) this.participants.push(makeCpu(i + 1, names[i], this.level));
    this.aliveCount = 99;
    this.playerDefense = 1; /* 正確率・コンボによる防御ボーナス倍率（1=なし） */
  }

  /* 高い正確率とコンボを維持するほど被ダメージが減る（技量への報酬） */
  CpuMatch.prototype.setPlayerAccuracy = function (accuracy, combo) {
    this.playerDefense = combo >= 20 ? 0.78
      : combo >= 10 ? 0.86
      : (accuracy >= 0.97 && combo >= 5) ? 0.92
      : combo >= 5 ? 0.96 : 1;
    return this.playerDefense;
  };

  CpuMatch.prototype.player = function () { return this.participants[0]; };

  CpuMatch.prototype.start = function () {
    this.running = true;
    this.refreshPlayerTarget();
    var self = this;
    this.participants.forEach(function (p) {
      if (!p.isPlayer) p.currentTargetId = self.chooseTarget(p, p.strategy, false);
    });
    return { ok: true };
  };

  CpuMatch.prototype.aliveOpponents = function (self) {
    return this.participants.filter(function (p) { return p.alive && p.id !== self.id; });
  };

  CpuMatch.prototype.powerScore = function (p) {
    return Math.min(p.speed, 3.5) * 3 + Math.min(p.ko, 5) * 2 + p.hp * 0.03;
  };

  /* 戦略に基づくターゲット選択。exact=true はプレイヤー用に決定的に選ぶ */
  CpuMatch.prototype.chooseTarget = function (attacker, strategy, exact) {
    var opponents = this.aliveOpponents(attacker);
    if (opponents.length === 0) return null;
    if (!exact) {
      /* 既に多くの参加者から狙われている相手は候補から外す（全参加者共通）。
         残り人数が減る終盤は上限を緩めて緊張感を維持する。 */
      var cap = this.aliveCount > 30 ? 3 : this.aliveCount > 10 ? 4 : 99;
      if (cap < 99) {
        var targeting = {};
        this.participants.forEach(function (p) {
          if (p.alive && p.currentTargetId !== null) {
            targeting[p.currentTargetId] = (targeting[p.currentTargetId] || 0) + 1;
          }
        });
        var uncapped = opponents.filter(function (p) {
          return (targeting[p.id] || 0) < cap || p.id === attacker.currentTargetId;
        });
        if (uncapped.length) opponents = uncapped;
      }
    }
    var self = this;
    if (strategy === "counter") {
      if (attacker.lastAttackerId !== null &&
          this.elapsed - (attacker.lastAttackerTime || 0) <= 3) {
        var last = this.participants[attacker.lastAttackerId];
        if (last && last.alive && last.id !== attacker.id &&
            (exact || Math.random() < 0.25)) return last.id;
      }
      var recent = Object.keys(attacker.recentAttackers)
        .map(function (id) { return self.participants[Number(id)]; })
        .filter(function (p) { return p && p.alive && p.id !== attacker.id; })
        .sort(function (a, b) {
          return (attacker.recentAttackers[b.id].total || 0) - (attacker.recentAttackers[a.id].total || 0);
        });
      if (recent.length) return recent[0].id;
      return pick(opponents).id;
    }
    if (strategy === "finisher") {
      var hpOf = function (p) { return p.hp; };
      /* 同HPの並び順で特定参加者（若いID）が偏らないよう、同点はランダムに並べる */
      var byHp = opponents.map(function (p) { return { p: p, key: hpOf(p), tie: Math.random() }; })
        .sort(function (a, b) { return a.key - b.key || a.tie - b.tie; })
        .map(function (x) { return x.p; });
      if (exact) return byHp[0].id;
      return weightedPick(byHp.slice(0, 14)).id;  /* CPUは下位14人から重み付き */
    }
    if (strategy === "strong") {
      var powerOf = function (p) { return self.powerScore(p); };
      var byPower = opponents.map(function (p) { return { p: p, key: powerOf(p), tie: Math.random() }; })
        .sort(function (a, b) { return b.key - a.key || a.tie - b.tie; })
        .map(function (x) { return x.p; });
      if (exact) return byPower[0].id;
      return weightedPick(byPower.slice(0, 6)).id;
    }
    /* random：自分と脱落者を除く全生存者から一様に選ぶ。
       人間プレイヤーへのヘイト補正はかけない。 */
    return pick(opponents).id;
  };

  function weightedPick(list) {
    var weights = list.map(function (_, i) { return list.length - i; });
    var total = weights.reduce(function (a, b) { return a + b; }, 0);
    var r = Math.random() * total;
    for (var i = 0; i < list.length; i++) {
      r -= weights[i];
      if (r <= 0) return list[i];
    }
    return list[list.length - 1];
  }

  /* プレイヤーの戦略・手動ターゲットを設定し、現在のターゲットを更新する。
     forceReselect=true のときは現在の対象を破棄し、戦略に従って選び直す
     （手動モードから自動モードへ戻った直後に固定が残らないようにするため） */
  CpuMatch.prototype.setPlayerTarget = function (strategy, manualTargetId, forceReselect) {
    var player = this.player();
    if (strategy) player.strategy = strategy;
    player.manualTargetId = (manualTargetId === undefined) ? player.manualTargetId : manualTargetId;
    if (forceReselect && player.manualTargetId === null) player.currentTargetId = null;
    this.refreshPlayerTarget();
    return player.currentTargetId;
  };

  CpuMatch.prototype.refreshPlayerTarget = function () {
    var player = this.player();
    if (!player.alive) { player.currentTargetId = null; return null; }
    if (player.manualTargetId !== null) {
      var manual = this.participants[player.manualTargetId];
      if (manual && manual.alive) { player.currentTargetId = manual.id; return manual.id; }
      player.manualTargetId = null; /* 手動ターゲットが脱落したら自動戦略へ */
    }
    /* ランダム戦略はターゲットが生きている間は固定し、攻撃のたびに抽選し直す */
    if (player.strategy === "random" && player.currentTargetId !== null) {
      var current = this.participants[player.currentTargetId];
      if (current && current.alive) return current.id;
    }
    player.currentTargetId = this.chooseTarget(player, player.strategy, true);
    return player.currentTargetId;
  };

  /* id を狙っている生存者の数（集中攻撃の表示用） */
  CpuMatch.prototype.attackersTargeting = function (id) {
    var count = 0;
    for (var i = 0; i < this.participants.length; i++) {
      var p = this.participants[i];
      if (p.alive && p.id !== id && p.currentTargetId === id) count++;
    }
    return count;
  };

  CpuMatch.prototype.applyDamage = function (attackerId, targetId, rawDamage) {
    if (this.finished) return null;
    var attacker = this.participants[attackerId];
    var target = this.participants[targetId];
    if (!attacker || !target || !target.alive || attackerId === targetId) return null;

    /* 多人数から集中攻撃されている場合はダメージ軽減（瞬殺防止） */
    var now = this.elapsed;
    var distinct = 0;
    for (var aid in target.recentAttackers) {
      if (now - target.recentAttackers[aid].time <= 3) distinct++;
    }
    var damage = rawDamage * (distinct >= 5 ? 0.35 : distinct >= 3 ? 0.5 : distinct >= 2 ? 0.7 : 1);
    /* 序盤は全参加者へのダメージを緩やかにし、開始直後の集中攻撃による即敗退を防ぐ */
    if (this.elapsed < 25) damage *= 0.75 + 0.25 * (this.elapsed / 25);
    if (target.isPlayer) damage *= this.playerDefense;
    /* 1秒間に受けたダメージが一定量を超えた分は大きく軽減する（全参加者共通） */
    if (!target.damageWindow || now - target.damageWindow.time > 1) {
      target.damageWindow = { time: now, total: 0 };
    }
    if (target.damageWindow.total > 10) damage *= 0.3;
    target.damageWindow.total += damage;
    damage = Math.round(damage * 10) / 10;

    target.hp = Math.max(0, Math.round((target.hp - damage) * 10) / 10);
    target.lastAttackerId = attackerId;
    target.lastAttackerTime = now;
    var rec = target.recentAttackers[attackerId] || { time: now, total: 0 };
    rec.time = now; rec.total += damage;
    target.recentAttackers[attackerId] = rec;
    attacker.currentTargetId = targetId;

    this.onEvent({ type: "damage", attackerId: attackerId, targetId: targetId, damage: damage });

    if (target.hp <= 0) this.eliminate(attacker, target);
    return damage;
  };

  CpuMatch.prototype.eliminate = function (killer, victim) {
    victim.alive = false;
    victim.rank = this.aliveCount;      /* 脱落時点の残り人数が順位 */
    victim.currentTargetId = null;
    this.aliveCount -= 1;
    if (killer && killer.alive) {
      killer.ko += 1;
      killer.hp = Math.min(killer.maxHp, killer.hp + 6); /* KO回復（全参加者共通） */
    }
    this.onEvent({
      type: "ko", killerId: killer ? killer.id : null, victimId: victim.id,
      victimRank: victim.rank, aliveCount: this.aliveCount
    });
    if (victim.isPlayer || this.aliveCount <= 1) this.finish();
    else this.refreshPlayerTarget();
  };

  CpuMatch.prototype.finish = function () {
    if (this.finished) return;
    this.finished = true;
    this.running = false;
    var player = this.player();
    if (player.alive) {
      player.rank = 1;
      this.winnerId = 0;
    } else {
      var winner = this.participants.filter(function (p) { return p.alive; })[0];
      /* プレイヤー脱落時点では試合を終了する（残りの順位は確定させない） */
      this.winnerId = winner ? winner.id : null;
    }
    this.onEvent({ type: "finish", winnerId: this.winnerId, playerRank: player.rank });
  };

  /* プレイヤーのタイピング成功による攻撃 */
  CpuMatch.prototype.playerAttack = function (damage) {
    var player = this.player();
    if (!this.running || !player.alive) return null;
    var targetId = this.refreshPlayerTarget();
    if (targetId === null) return null;
    /* 戦略ごとの攻撃力補正：強者狙い・カウンターは高火力、とどめ狙いは控えめ */
    var strategyMul = player.manualTargetId !== null ? 1
      : player.strategy === "strong" ? 1.3
      : player.strategy === "counter" ? 1.15
      : player.strategy === "finisher" ? 0.8 : 1;
    player.lastAttackElapsed = this.elapsed;
    var dealt = this.applyDamage(0, targetId, damage * strategyMul);
    this.refreshPlayerTarget();
    return { targetId: targetId, damage: dealt };
  };

  CpuMatch.prototype.updatePhase = function () {
    var phase = 0;
    for (var i = PHASE_TIME.length - 1; i >= 0; i--) {
      if (this.elapsed >= PHASE_TIME[i]) { phase = i; break; }
    }
    if (this.aliveCount <= 4) phase = Math.max(phase, 3);
    else if (this.aliveCount <= 12) phase = Math.max(phase, 2);
    if (phase > this.phase) {
      this.phase = phase;
      this.onEvent({ type: "paceup", phase: phase });
    }
  };

  CpuMatch.prototype.cpuAttack = function (cpu) {
    /* 状況に応じて戦略を適応させる */
    var attackers = this.attackersTargeting(cpu.id);
    if (attackers >= 3 && Math.random() < 0.6) cpu.strategy = "counter";
    else if (cpu.hp < 35 && Math.random() < 0.5) cpu.strategy = Math.random() < 0.5 ? "finisher" : "counter";
    else if (cpu.ko >= 5 && cpu.hp > 70 && Math.random() < 0.25) cpu.strategy = "strong";
    else if (Math.random() < 0.32) cpu.strategy = cpu.baseStrategy;

    /* 表示中の意図ターゲット（currentTargetId）をそのまま攻撃する。
       選択した対象と実際にダメージを受ける対象を一致させる。 */
    var targetId = cpu.currentTargetId;
    var intended = targetId !== null ? this.participants[targetId] : null;
    if (!intended || !intended.alive || targetId === cpu.id) {
      targetId = this.chooseTarget(cpu, cpu.strategy, false);
      cpu.currentTargetId = targetId;
    }
    if (targetId === null) return;
    var len = cpu.promptLen;
    var damage = (2.2 + len * 0.3) * (0.75 + cpu.speed / 6)
      + Math.min(cpu.combo, 15) * 0.1;
    damage *= PHASE_DAMAGE[this.phase] * this.level.damage * rand(0.9, 1.1);
    this.applyDamage(cpu.id, targetId, damage);
  };

  CpuMatch.prototype.tick = function (dt) {
    if (!this.running || this.finished) return;
    this.elapsed += dt;
    this.updatePhase();
    var speedMul = PHASE_SPEED[this.phase];
    for (var i = 1; i < this.participants.length; i++) {
      var cpu = this.participants[i];
      if (!cpu.alive) continue;
      cpu.tempoTimer -= dt;
      if (cpu.tempoTimer <= 0) { cpu.tempo = rand(0.85, 1.18); cpu.tempoTimer = rand(2, 5); }
      cpu.intentTimer -= dt;
      if (cpu.intentTimer <= 0) {
        cpu.intentTimer = rand(0.8, 1.6);
        var intended = this.chooseTarget(cpu, cpu.strategy, false);
        if (intended !== null) cpu.currentTargetId = intended;
      }
      var adrenaline = cpu.hp < 30 ? 1.08 : 1;
      cpu.progress += cpu.speed * cpu.tempo * speedMul * adrenaline * dt;
      if (cpu.progress >= cpu.promptLen) {
        cpu.progress = 0;
        var range = CPU_PROMPT_LEN[this.phase];
        cpu.promptLen = randInt(range[0], range[1]);
        if (Math.random() > cpu.accuracy) {
          cpu.combo = 0;
          cpu.progress = -cpu.speed * 0.35; /* ミスによる遅延 */
        } else {
          cpu.combo += 1;
          cpu.maxCombo = Math.max(cpu.maxCombo, cpu.combo);
          this.cpuAttack(cpu);
          if (this.finished) return;
        }
      }
    }
    /* プレイヤーのターゲット（とどめ/強者/カウンター）は状況変化に追随 */
    var player = this.player();
    if (player.alive && player.manualTargetId === null && player.strategy !== "random") {
      this.refreshPlayerTarget();
    }
  };

  T99.CpuMatch = CpuMatch;
  T99.MAX_HP = MAX_HP;
  T99.STRATEGIES = STRATEGIES;
})(typeof window !== "undefined" ? window : globalThis);
