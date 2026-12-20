/* TYPING 99 - オンライン対戦エンジン
   待機画面（UI）と通信処理を分離する。
   - OnlineLobby: マッチング待機の状態管理と、将来の WebSocket 接続。
     サーバーURL未設定の間は接続せず、参加者は常に0人のまま。
     実際に接続していない参加者を生成・表示することはしない。
   - OnlineMatch: CPU対戦（cpu-engine.js）と同じインターフェースの対戦本体。
     99人全員が人間プレイヤーで集まった場合のみ開始する（CPU補充なし）。 */
(function (global) {
  "use strict";
  var T99 = global.T99 = global.T99 || {};

  var MAX_PLAYERS = 99;
  var COUNTDOWN_SECONDS = 10;

  /* ===== マッチング待機（通信処理） =====
     状態: "disconnected"（サーバー未接続）/ "connecting" / "waiting"（待機中）
           / "countdown"（99人集合・開始カウントダウン中）
     onUpdate(state) で UI へ状態を通知する。UI側は表示だけを行う。 */
  function OnlineLobby(options) {
    options = options || {};
    this.serverUrl = options.serverUrl || null; /* 将来 WebSocket サーバーのURLを設定する */
    this.onUpdate = options.onUpdate || function () {};
    this.state = "disconnected";
    this.participants = []; /* サーバーから受け取った実際の参加者のみ */
    this.countdown = null;  /* 残り秒数（countdown 状態のとき） */
    this.socket = null;
    this.countdownTimer = null;
  }
  OnlineLobby.prototype.snapshot = function () {
    return {
      state: this.state,
      participants: this.participants.slice(),
      count: this.participants.length,
      maxPlayers: MAX_PLAYERS,
      countdown: this.countdown
    };
  };
  OnlineLobby.prototype.emit = function () { this.onUpdate(this.snapshot()); };

  OnlineLobby.prototype.connect = function (playerName) {
    if (!this.serverUrl) {
      /* サーバー未接続：参加者を捏造せず、未接続状態をそのまま通知する */
      this.state = "disconnected";
      this.participants = [];
      this.countdown = null;
      this.emit();
      return { ok: false, reason: "オンラインサービス未接続" };
    }
    var self = this;
    this.state = "connecting";
    this.emit();
    try {
      this.socket = new global.WebSocket(this.serverUrl);
    } catch (e) {
      this.state = "disconnected";
      this.emit();
      return { ok: false, reason: "オンラインサービス未接続" };
    }
    this.socket.onopen = function () {
      self.state = "waiting";
      self.socket.send(JSON.stringify({ type: "join", name: playerName || "" }));
      self.emit();
    };
    this.socket.onmessage = function (ev) { self.handleMessage(ev.data); };
    this.socket.onclose = function () {
      self.stopCountdown();
      self.state = "disconnected";
      self.participants = [];
      self.countdown = null;
      self.emit();
    };
    this.socket.onerror = function () { /* onclose で未接続へ戻す */ };
    return { ok: true };
  };

  /* サーバーからのメッセージ処理（将来の WebSocket 接続用）
     {type:"participants", names:[...]} 実際の参加者一覧
     {type:"countdown", seconds:10}     開始カウントダウン */
  OnlineLobby.prototype.handleMessage = function (data) {
    var msg;
    try { msg = JSON.parse(data); } catch (e) { return; }
    if (msg.type === "participants" && Array.isArray(msg.names)) {
      this.participants = msg.names.slice(0, MAX_PLAYERS);
      if (this.participants.length >= MAX_PLAYERS) {
        this.startCountdown(COUNTDOWN_SECONDS);
      } else {
        this.stopCountdown();
        this.countdown = null;
        if (this.state !== "disconnected") this.state = "waiting";
      }
      this.emit();
    } else if (msg.type === "countdown") {
      this.startCountdown(Math.max(0, Math.floor(msg.seconds || COUNTDOWN_SECONDS)));
      this.emit();
    }
  };

  OnlineLobby.prototype.startCountdown = function (seconds) {
    var self = this;
    this.stopCountdown();
    this.state = "countdown";
    this.countdown = seconds;
    this.emit();
    this.countdownTimer = global.setInterval(function () {
      self.countdown -= 1;
      if (self.countdown <= 0) {
        self.stopCountdown();
        self.countdown = 0;
      }
      self.emit();
    }, 1000);
  };
  OnlineLobby.prototype.stopCountdown = function () {
    if (this.countdownTimer) {
      global.clearInterval(this.countdownTimer);
      this.countdownTimer = null;
    }
  };

  /* マッチングキャンセル：接続を切り、待機状態を初期化する */
  OnlineLobby.prototype.cancel = function () {
    this.stopCountdown();
    if (this.socket) {
      try { this.socket.close(); } catch (e) {}
      this.socket = null;
    }
    this.state = "disconnected";
    this.participants = [];
    this.countdown = null;
    this.emit();
  };

  /* ===== オンライン対戦本体（将来実装） ===== */
  function OnlineMatch(options) {
    options = options || {};
    this.onEvent = options.onEvent || function () {};
    this.participants = [];
    this.aliveCount = 0;
    this.elapsed = 0;
    this.phase = 0;
    this.running = false;
    this.finished = false;
  }
  OnlineMatch.prototype.start = function () {
    return { ok: false, reason: "オンラインサービス未接続" };
  };
  OnlineMatch.prototype.tick = function () {};
  OnlineMatch.prototype.playerAttack = function () { return null; };
  OnlineMatch.prototype.setPlayerTarget = function () { return null; };
  OnlineMatch.prototype.refreshPlayerTarget = function () { return null; };
  OnlineMatch.prototype.attackersTargeting = function () { return 0; };
  OnlineMatch.prototype.player = function () { return null; };

  T99.OnlineLobby = OnlineLobby;
  T99.OnlineMatch = OnlineMatch;
  T99.ONLINE_MAX_PLAYERS = MAX_PLAYERS;
  T99.ONLINE_COUNTDOWN_SECONDS = COUNTDOWN_SECONDS;
})(typeof window !== "undefined" ? window : globalThis);
