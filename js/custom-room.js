/* TYPING 99 - カスタムルーム（クライアント）
   ルーム作成は Worker の /room/create、対戦は /room/<ID>/ws の WebSocket。
   HP・ダメージ・勝敗・設定・パスワード検証はサーバー側で管理される。
   サーバー未接続時は架空の参加者を表示しない。 */
(function (global) {
  "use strict";
  var T99 = global.T99 = global.T99 || {};

  function httpBase() {
    var url = (T99.ONLINE_CONFIG || {}).matchServerUrl || "";
    return url.replace(/^wss:/, "https:").replace(/^ws:/, "http:").replace(/\/ws$/, "");
  }
  function wsBase() {
    var url = (T99.ONLINE_CONFIG || {}).matchServerUrl || "";
    return url.replace(/\/ws$/, "");
  }

  function CustomRoomClient(options) {
    options = options || {};
    this.onUpdate = options.onUpdate || function () {};
    this.onPrompt = options.onPrompt || function () {};
    this.ws = null;
    this.sessionId = null;
    this.roomId = null;
    this.state = null;      // サーバーからの room_state
    this.countdown = null;
    this.result = null;
    this.lastAttack = null;
    this.error = null;
    this.kicked = false;
    this.connected = false;
  }
  CustomRoomClient.prototype.emit = function () { this.onUpdate(this); };

  /* ルーム作成（ID発行はサーバー側。重複防止もサーバー側） */
  CustomRoomClient.createRoom = function (roomName, settings, password) {
    var base = httpBase();
    if (!base) return Promise.resolve({ ok: false, reason: "オンラインサービス未接続" });
    return fetch(base + "/room/create", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ roomName: roomName, settings: settings, password: password || "" })
    }).then(function (r) { return r.json(); })
      .catch(function () { return { ok: false, reason: "オンラインサービス未接続" }; });
  };

  CustomRoomClient.prototype.join = function (roomId, name, playerId, password, spectator) {
    var base = wsBase();
    if (!base) {
      this.error = "オンラインサービス未接続";
      this.emit();
      return { ok: false, reason: this.error };
    }
    this.roomId = String(roomId || "").toUpperCase();
    var self = this;
    try {
      this.ws = new global.WebSocket(base + "/room/" + this.roomId + "/ws");
    } catch (e) {
      this.error = "オンラインサービス未接続";
      this.emit();
      return { ok: false, reason: this.error };
    }
    this.ws.onopen = function () {
      self.connected = true;
      self.send({ type: "join", name: name || "", playerId: playerId || null,
        password: password || "", spectator: !!spectator });
      self.emit();
    };
    this.ws.onmessage = function (ev) { self.handleMessage(ev.data); };
    this.ws.onclose = function () { self.connected = false; self.emit(); };
    this.ws.onerror = function () {};
    return { ok: true };
  };
  CustomRoomClient.prototype.send = function (msg) {
    if (this.ws && this.ws.readyState === 1) this.ws.send(JSON.stringify(msg));
  };
  CustomRoomClient.prototype.leave = function () {
    this.send({ type: "leave" });
    if (this.ws) { try { this.ws.close(); } catch (e) {} this.ws = null; }
    this.connected = false;
  };
  CustomRoomClient.prototype.updateSettings = function (settings, roomName, password) {
    this.send({ type: "settings", settings: settings, roomName: roomName, password: password });
  };
  CustomRoomClient.prototype.setLocked = function (locked) {
    this.send({ type: "lock", locked: !!locked });
  };
  CustomRoomClient.prototype.kick = function (targetId) {
    this.send({ type: "kick", targetId: targetId });
  };
  CustomRoomClient.prototype.start = function () { this.send({ type: "start" }); };
  CustomRoomClient.prototype.spectate = function () { this.send({ type: "spectate" }); };
  /* ダメージ値は送らない（サーバーが検証・計算する） */
  CustomRoomClient.prototype.completePrompt = function (promptId, keys, misses, elapsedMs, guideLen, strategy, targetId) {
    this.send({ type: "complete", promptId: promptId, keys: keys, misses: misses,
      elapsedMs: Math.round(elapsedMs), guideLen: guideLen,
      strategy: strategy || "random", targetId: targetId || null });
  };
  CustomRoomClient.prototype.skip = function () { this.send({ type: "skip" }); };
  CustomRoomClient.prototype.isHost = function () {
    return !!(this.state && this.sessionId && this.state.hostSessionId === this.sessionId);
  };

  CustomRoomClient.prototype.handleMessage = function (data) {
    var msg;
    try { msg = JSON.parse(data); } catch (e) { return; }
    if (msg.type === "welcome") this.sessionId = msg.sessionId;
    else if (msg.type === "room_state") this.state = msg;
    else if (msg.type === "countdown") this.countdown = msg.seconds;
    else if (msg.type === "start") this.countdown = null;
    else if (msg.type === "prompt") this.onPrompt(msg);
    else if (msg.type === "attack") this.lastAttack = msg;
    else if (msg.type === "result") this.result = msg.result;
    else if (msg.type === "error") this.error = msg.reason;
    else if (msg.type === "kicked") this.kicked = true;
    this.emit();
  };

  /* 招待リンク（現在のページURLに ?room=ID を付けたもの） */
  T99.customRoomInviteUrl = function (roomId) {
    var loc = global.location;
    return loc.origin + loc.pathname + "?room=" + encodeURIComponent(roomId);
  };
  T99.CustomRoomClient = CustomRoomClient;
})(typeof window !== "undefined" ? window : globalThis);
