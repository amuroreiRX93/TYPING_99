/* TYPING 99 - オンライン1VS1対戦（クライアント）
   通信は Cloudflare Workers + Durable Objects の WebSocket サーバー。
   HP・ダメージ・勝敗はサーバー側で管理され、クライアントは
   入力結果（キー数・ミス数・所要時間）だけを送る。ダメージ値は送れない。
   サーバー未設定・未接続の間は「オンラインサービス未接続」と表示し、
   架空の参加者やマッチング演出は表示しない。 */
(function (global) {
  "use strict";
  var T99 = global.T99 = global.T99 || {};

  function Online1v1(options) {
    options = options || {};
    this.serverUrl = (T99.ONLINE_CONFIG || {}).matchServerUrl || "";
    this.onUpdate = options.onUpdate || function () {};
    this.state = "disconnected"; // disconnected/connecting/waiting/countdown/playing/finished
    this.ws = null;
    this.sessionId = null;
    this.players = [];
    this.count = 0;
    this.maxPlayers = 2;
    this.remainingSec = null;
    this.countdown = null;
    this.result = null;
    this.lastAttack = null;
  }
  Online1v1.prototype.snapshot = function () {
    return {
      state: this.state, sessionId: this.sessionId, players: this.players,
      count: this.count, maxPlayers: this.maxPlayers,
      remainingSec: this.remainingSec, countdown: this.countdown,
      result: this.result, lastAttack: this.lastAttack
    };
  };
  Online1v1.prototype.emit = function () { this.onUpdate(this.snapshot()); };

  Online1v1.prototype.connect = function (name, playerId) {
    if (!this.serverUrl) {
      this.state = "disconnected";
      this.players = [];
      this.count = 0;
      this.emit();
      return { ok: false, reason: "オンラインサービス未接続" };
    }
    var self = this;
    this.state = "connecting";
    this.emit();
    try {
      this.ws = new global.WebSocket(this.serverUrl);
    } catch (e) {
      this.state = "disconnected";
      this.emit();
      return { ok: false, reason: "オンラインサービス未接続" };
    }
    this.ws.onopen = function () {
      self.state = "waiting";
      self.send({ type: "join", name: name || "", playerId: playerId || null });
      self.emit();
    };
    this.ws.onmessage = function (ev) { self.handleMessage(ev.data); };
    this.ws.onclose = function () {
      if (self.state !== "finished") self.state = "disconnected";
      self.emit();
    };
    this.ws.onerror = function () { /* onclose で未接続へ */ };
    return { ok: true };
  };
  Online1v1.prototype.send = function (msg) {
    if (this.ws && this.ws.readyState === 1) this.ws.send(JSON.stringify(msg));
  };
  Online1v1.prototype.cancel = function () {
    this.send({ type: "cancel" });
    if (this.ws) { try { this.ws.close(); } catch (e) {} this.ws = null; }
    this.state = "disconnected";
    this.players = [];
    this.count = 0;
    this.emit();
  };
  /* 問題完了の申告（ダメージ値は送らない。サーバーが検証・計算する） */
  Online1v1.prototype.completePrompt = function (promptId, keys, misses, elapsedMs, guideLen) {
    this.send({ type: "complete", promptId: promptId, keys: keys, misses: misses,
      elapsedMs: Math.round(elapsedMs), guideLen: guideLen });
  };
  Online1v1.prototype.skip = function () { this.send({ type: "skip" }); };

  Online1v1.prototype.handleMessage = function (data) {
    var msg;
    try { msg = JSON.parse(data); } catch (e) { return; }
    if (msg.type === "welcome") {
      this.sessionId = msg.sessionId;
    } else if (msg.type === "state") {
      this.players = msg.players || [];
      this.count = msg.count || 0;
      this.maxPlayers = msg.maxPlayers || 2;
      this.remainingSec = msg.remainingSec;
      if (msg.state === "waiting" && this.state !== "playing") this.state = "waiting";
      if (msg.state === "playing") this.state = "playing";
    } else if (msg.type === "countdown") {
      this.state = "countdown";
      this.countdown = msg.seconds;
    } else if (msg.type === "start") {
      this.state = "playing";
      this.countdown = null;
    } else if (msg.type === "prompt") {
      this.currentPrompt = msg;
      if (this.onPrompt) this.onPrompt(msg);
    } else if (msg.type === "attack") {
      this.lastAttack = msg;
    } else if (msg.type === "result") {
      this.state = "finished";
      this.result = msg.result;
    }
    this.emit();
  };

  T99.Online1v1 = Online1v1;
})(typeof window !== "undefined" ? window : globalThis);
