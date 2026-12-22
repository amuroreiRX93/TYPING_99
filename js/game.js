/* TYPING 99 - UI / ゲーム進行
画面遷移、キーボード入力、描画、結果・ランキング・X共有を担当する。
戦闘シミュレーション本体は cpu-engine.js（オンラインは online-engine.js）。 */
(function (global) {
"use strict";
var T99 = global.T99 = global.T99 || {};
var $ = function (id) { return document.getElementById(id);};

var STRATEGY_NAMES = {
random: "ランダム", counter: "カウンター", finisher: "とどめ狙い", strong: "強者狙い"
};

var profile = T99.Storage.loadProfile();
var settings = T99.Storage.loadSettings();

var engine = null; /* CpuMatch / OnlineMatch（同じインターフェース） */
var screen = "title";
var strategy = "random";
/* ターゲットモードは targetMode で一元管理する（auto / selecting / manual）。
   manualTargetId は manual のときだけ有効、candidateId は selecting のときだけ有効。
   selecting は表示・入力分岐用の派生フラグで、setTargetMode() でのみ変更する。 */
var targetMode = "auto";
var manualTargetId = null;
var selecting = false;
var candidateId = null;
var session = null; /* 現在のお題 TypingSession */
var promptStartedAt = 0;
var promptTimeLimit = 10;
function makePromptDeck() {
return new T99.PromptDeck();
}
var promptDeck = null; /* 1試合分の出題履歴（重複防止） */
var combo = 0, maxCombo = 0;
var correctKeys = 0, missKeys = 0;
var keyTimes = []; /* 直近の正打時刻（速度推定用） */
var rafId = null, lastFrameAt = 0, lastPanelAt = 0;
var countdownTimers = [];
var resultSaved = false, lastResult = null;
var swallowNUntil = 0; /* 語末の「ん」を nn と打つ人の2打目を吸収する期限 */

/* ================= サウンド =================
   BGM/効果音は audio.js（自作シンセサイズ）に集約。
   自動再生制限のため、最初のユーザー操作で初期化する。 */
function applyAudioSettings() {
T99.Audio.setVolumes({
bgmVolume: settings.bgmVolume,
seVolume: settings.seVolume,
muted: settings.muted
});
}
function unlockAudio() {
applyAudioSettings();
T99.Audio.unlock();
}
function playSe(name, options) { T99.Audio.playSe(name, options); }

/* 残り人数とフェーズ（ペースアップ）に応じてバトルBGMを選ぶ */
function battleScene() {
if (!engine) return "early";
if (engine.aliveCount <= 2) return "final2";
if (engine.aliveCount <= 10) return "final10";
return ["early", "mid", "late", "late"][engine.phase] || "early";
}
/* オンライン対戦BGM（既存シーン流用、クロスフェードはAudio側） */
function onlineBattleScene(aliveCount, remainingSec) {
if (remainingSec !== null && remainingSec <= 30) return "final2";
if (aliveCount <= 10 && aliveCount > 2) return "final10";
if (remainingSec !== null && remainingSec <= 60) return "late";
if (remainingSec !== null && remainingSec <= 120) return "mid";
return "early";
}
function updateBattleBgm() {
if (screen === "game" && engine && !engine.finished) T99.Audio.setScene(battleScene());
}

/* ================= 画面遷移 ================= */
function showScreen(name) {
screen = name;
["title", "game", "result", "online"].forEach(function (s) {
$("screen-" + s).classList.toggle("active", s === name);
});
}

function playerName() {
var name = ($("player-name").value || "").trim().slice(0, 12);
return name || "ゲスト";
}

function saveName() {
profile.name = playerName();
T99.Storage.saveProfile(profile);
renderProfile();
}

function renderProfile() {
var el = $("profile-stats");
if (!profile.games) {
el.innerHTML = "まだ戦績がありません。最初の試合に挑戦しよう！";
return;
}
el.innerHTML =
"戦績 <b>" + profile.games + "戦 " + profile.wins + "勝</b>" +
"　最高順位 <b>" + profile.bestRank + "位</b>　総KO <b>" + profile.totalKo + "</b><br>" +
"自己ベスト：最大コンボ <b>" + profile.bestCombo + "</b>" +
"　速度 <b>" + profile.bestSpeed + " 打/分</b>" +
"　正確率 <b>" + profile.bestAccuracy + "%</b>";
}

/* ================= モーダル ================= */
/* オンライン専用画面へ遷移して描画（モーダルではない） */
function showOnlineScreen(html) {
$("online-screen-content").innerHTML = html;
showScreen("online");
window.scrollTo(0, 0);
}
function backToTitleFromOnline() {
try{var u=new URL(location.href);u.searchParams.delete("room");history.replaceState(null,"",u.toString());}catch(e){}
showScreen("title");
}
function openModal(html, wide) {
$("modal-content").innerHTML = html;
document.querySelector(".modal").classList.toggle("modal-wide", !!wide);
$("modal-overlay").classList.remove("hidden");
}
function closeModal() { $("modal-overlay").classList.add("hidden");}
function modalOpen() { return!$("modal-overlay").classList.contains("hidden");}

/* ===== オンライン対戦マッチング待機画面 =====
   表示だけを担当し、通信・状態管理は online-engine.js の OnlineLobby が行う。
   サーバー未接続の間は参加者0人のまま「オンラインサービス未接続」と表示する。 */
var onlineLobby = null;
function showOnline() {
openModal(
'<div class="online-lobby">' +
'<h2 class="online-title">ONLINE BATTLE</h2>' +
'<div class="online-status" id="online-status">オンラインサービス未接続</div>' +
'<div class="online-count"><span id="online-count">0</span>/99</div>' +
'<div class="online-matching" id="online-matching"><span class="online-spinner"></span>' +
'<span class="online-dots">マッチング中</span></div>' +
'<div class="online-countdown hidden" id="online-countdown"></div>' +
'<div class="online-participants" id="online-participants">' +
'<p class="empty-note">参加者はまだいません</p></div>' +
'<p class="empty-note">99人全員が人間プレイヤーで集まったら開始します（CPU補充なし）。</p>' +
'<button id="btn-online-cancel" class="btn" type="button">マッチングキャンセル</button>' +
"</div>"
);
onlineLobby = new T99.OnlineLobby({ onUpdate: renderOnlineLobby });
$("btn-online-cancel").addEventListener("click", cancelOnlineLobby);
onlineLobby.connect(profile.name);
}
function renderOnlineLobby(state) {
if (!$("online-count")) return;
$("online-count").textContent = state.count;
var statusText = {
disconnected: "オンラインサービス未接続",
connecting: "サーバーへ接続中…",
waiting: "参加者を待っています",
countdown: "99人集まりました！まもなく開始します"
}[state.state] || state.state;
$("online-status").textContent = statusText;
var list = $("online-participants");
if (state.participants.length === 0) {
list.innerHTML = '<p class="empty-note">参加者はまだいません</p>';
} else {
list.innerHTML = state.participants.map(function (name) {
return '<span class="online-participant">' + escapeHtml(name) + "</span>";
}).join("");
}
var cd = $("online-countdown");
if (state.state === "countdown" && state.countdown !== null) {
cd.classList.remove("hidden");
cd.textContent = "開始まで " + state.countdown + " 秒";
} else {
cd.classList.add("hidden");
cd.textContent = "";
}
}
function cancelOnlineLobby() {
if (onlineLobby) { onlineLobby.cancel(); onlineLobby = null; }
closeModal();
}

/* ===== オンライン1VS1対戦画面 =====
   表示と入力だけを担当。HP・ダメージ・勝敗はサーバー側で管理される。
   サーバー未接続時は参加者0人のまま「オンラインサービス未接続」と表示する。 */
var online1v1 = null;
var online1v1Session = null;
var online1v1Prompt = null;
var online1v1Keys = 0;
var online1v1Misses = 0;
var online1v1StartedAt = 0;
var online1v1TotalKeys = 0;
var online1v1TotalMisses = 0;
var online1v1MatchStartAt = 0;
var o1LastAttackSeen = null; /* 攻撃SEを1回だけ鳴らすための既読管理 */
function showOnline1v1() {
showOnlineScreen(
'<div class="online-lobby">' +
'<h2 class="online-title">ONLINE 1VS1</h2>' +
'<div class="online-status" id="o1-status">オンラインサービス未接続</div>' +
'<div class="online-count" id="o1-count-wrap"><span id="o1-count">0</span>/2</div>' +
'<div id="o1-players" class="online-participants"><p class="empty-note">参加者はまだいません</p></div>' +
'<div id="o1-battle" class="hidden">' +
'<div class="vs-layout">' +
'<div class="vs-side vs-me" id="o1-my-card"><div class="vs-name" id="o1-my-name"></div>' +
'<div class="vs-hp-bar"><div id="o1-my-hp" class="vs-hp-fill"></div></div>' +
'<div class="vs-hp-num">HP <span id="o1-my-hp-num">150</span></div>' +
'<div class="vs-stat">スコア <strong id="o1-score">0</strong></div>' +
'<div class="vs-stat">コンボ <strong id="o1-combo">0</strong></div></div>' +
'<div class="vs-center">' +
'<div class="o1-meta">残り <span id="o1-time">3:00</span> ／ <span id="o1-phase">序盤</span></div>' +
'<div class="vs-prompt-box"><div id="o1-prompt" class="o1-prompt"></div>' +
'<div id="o1-kana" class="o1-kana"></div>' +
'<div id="o1-romaji" class="o1-romaji"></div></div>' +
'<div id="o1-attack" class="o1-attack"></div>' +
'<button id="btn-o1-skip" class="btn btn-small" type="button">スキップ（HP-5）</button>' +
'</div>' +
'<div class="vs-side vs-op" id="o1-op-card"><div class="vs-name" id="o1-op-name"></div>' +
'<div class="vs-hp-bar"><div id="o1-op-hp" class="vs-hp-fill enemy"></div></div>' +
'<div class="vs-hp-num">HP <span id="o1-op-hp-num">150</span></div>' +
'<div class="vs-stat" id="o1-op-status">対戦中</div></div>' +
'</div></div>' +
'<div id="o1-result" class="o1-result hidden"></div>' +
'<button id="btn-o1-rematch" class="btn btn-primary hidden" type="button">もう一度対戦</button> ' +
'<button id="btn-o1-cancel" class="btn" type="button">マッチングキャンセル</button>' +
"</div>"
);
online1v1Score = makeScoreTracker(); online1v1ScoreSaved = false; o1LastAttackSeen = null;
online1v1TotalKeys = 0; online1v1TotalMisses = 0; online1v1MatchStartAt = Date.now();
online1v1 = new T99.Online1v1({ onUpdate: renderOnline1v1 });
online1v1.onPrompt = startOnline1v1Prompt;
$("btn-o1-cancel").addEventListener("click", cancelOnline1v1);
$("btn-o1-rematch").addEventListener("click", function () {
if (this.disabled) return;
this.disabled = true;
if (online1v1) {
online1v1.onUpdate = function () {}; online1v1.onPrompt = null;
try { online1v1.cancel(); } catch (e) {}
}
online1v1 = null; online1v1Session = null; online1v1Prompt = null;
showOnline1v1();
});
$("btn-o1-skip").addEventListener("click", function () {
if (online1v1) { playSe("strategy"); online1v1.skip(); }
});
document.addEventListener("keydown", online1v1Keydown);
online1v1.connect(profile.name, profile.onlinePlayerId);
}
function renderOnline1v1(state) {
if (!$("o1-status")) return;
var statusText = {
disconnected: "オンラインサービス未接続",
connecting: "サーバーへ接続中…",
waiting: "対戦相手を待っています",
countdown: "対戦相手が見つかりました！開始まで " + state.countdown + " 秒",
playing: "対戦中",
finished: "試合終了"
}[state.state] || state.state;
$("o1-status").textContent = statusText;
if (state.state === "playing") {
unlockAudio();
T99.Audio.setScene(onlineBattleScene(2, state.remainingSec));
} else if (state.state === "waiting" || state.state === "countdown" || state.state === "connecting") {
T99.Audio.setScene("title");
}
$("btn-o1-cancel").textContent = state.state === "playing" ? "対戦から退出" :
state.state === "finished" ? "タイトルへ" : "マッチングキャンセル";
$("o1-count").textContent = state.count;
var list = $("o1-players");
list.innerHTML = state.players.length ? state.players.map(function (p) {
return '<span class="online-participant">' + escapeHtml(p.name) + "</span>";
}).join("") : '<p class="empty-note">参加者はまだいません</p>';
var me = null, op = null;
state.players.forEach(function (p) {
if (p.sessionId === state.sessionId) me = p; else op = p;
});
var inBattle1v1 = state.state === "playing" || state.state === "countdown" || state.state === "finished";
$("o1-count-wrap").classList.toggle("hidden", inBattle1v1);
$("o1-players").classList.toggle("hidden", inBattle1v1);
if (state.state === "playing" || state.state === "finished") {
$("o1-battle").classList.remove("hidden");
if (me) {
$("o1-my-name").textContent = me.name;
$("o1-my-hp").style.width = Math.max(0, me.hp / 150 * 100) + "%";
$("o1-my-hp-num").textContent = Math.ceil(me.hp);
$("o1-combo").textContent = me.combo;
$("o1-score").textContent = online1v1Score.score;
}
if (op) {
$("o1-op-name").textContent = op.name;
$("o1-op-hp").style.width = Math.max(0, op.hp / 150 * 100) + "%";
$("o1-op-hp-num").textContent = Math.ceil(op.hp);
}
if (state.remainingSec !== null) {
var m = Math.floor(state.remainingSec / 60), sec = state.remainingSec % 60;
$("o1-time").textContent = m + ":" + (sec < 10 ? "0" : "") + sec;
}
}
if (state.remainingSec !== null) {
var elapsed1v1 = 180 - state.remainingSec;
$("o1-phase").textContent = elapsed1v1 < 35 ? "序盤" : elapsed1v1 < 80 ? "中盤" :
elapsed1v1 < 135 ? "終盤（ペースアップ）" : "最終盤（ペースアップ）";
}
if (state.lastAttack) {
var mine = state.lastAttack.from === state.sessionId;
var koHit = state.lastAttack.hits && state.lastAttack.hits.some(function (h) { return h.hp <= 0; });
$("o1-attack").textContent = koHit ? "KO！" :
mine ? "攻撃！ " + state.lastAttack.damage + " ダメージ" :
"被弾！ " + state.lastAttack.damage + " ダメージ";
if (state.lastAttack !== o1LastAttackSeen) {
o1LastAttackSeen = state.lastAttack;
playSe(koHit ? "ko" : mine ? "attack" : "hurt");
var hitCard = mine ? $("o1-op-card") : $("o1-my-card");
if (hitCard) {
hitCard.classList.remove("vs-hit", "vs-attack-flash");
void hitCard.offsetWidth;
hitCard.classList.add(mine ? "vs-attack-flash" : "vs-hit");
}
}
}
if (op && op.hp <= 0) $("o1-op-card").classList.add("vs-ko");
if (me && me.hp <= 0) $("o1-my-card").classList.add("vs-ko");
if (op) $("o1-op-status").textContent = op.hp <= 0 ? "KO" : op.connected === false ? "切断中" : "対戦中";
var hpZero = me && op && (me.hp <= 0 || op.hp <= 0);
if (hpZero && !state.result) {
document.querySelector(".vs-prompt-box").classList.add("hidden");
$("btn-o1-skip").classList.add("hidden");
var pendingEl = $("o1-result");
pendingEl.classList.remove("hidden");
pendingEl.innerHTML = '<div class="o1-result-title">結果確認中…</div>';
}
if (state.state === "finished" && state.result) {
var r = state.result;
var text = r.draw ? "引き分け" :
(r.winnerSessionId === state.sessionId ? "勝利！" : "敗北");
var el = $("o1-result");
el.classList.remove("hidden");
var mins = Math.max(1 / 60, (Date.now() - (online1v1MatchStartAt || Date.now())) / 60000);
var speed = Math.round((online1v1TotalKeys || 0) / mins);
var acc = online1v1TotalKeys ? Math.round(1000 * (online1v1TotalKeys - (online1v1TotalMisses || 0)) / online1v1TotalKeys) / 10 : 100;
el.innerHTML = '<div class="o1-result-title">' + text + '</div>' +
'<div class="o1-result-stats">スコア <strong>' + online1v1Score.score + '</strong> 点 ／ 自己ベスト <strong>' + Math.max(online1v1Score.score, T99.Storage.loadBestScores().online1v1 || 0) + '</strong> 点<br>' +
'KO数 <strong>' + (r.draw ? 0 : r.winnerSessionId === state.sessionId ? 1 : 0) + '</strong> ／ タイピング速度 <strong>' + speed + '</strong> 打/分 ／ 正確率 <strong>' + acc + '%</strong></div>';
document.querySelector(".vs-prompt-box").classList.add("hidden");
$("btn-o1-skip").classList.add("hidden");
$("btn-o1-rematch").classList.remove("hidden");
$("btn-o1-cancel").textContent = "タイトルへ";
T99.Audio.setScene(r.draw ? "title" : r.winnerSessionId === state.sessionId ? "win" : "lose");
if (!online1v1ScoreSaved) {
online1v1ScoreSaved = true;
if (!r.draw) playSe(r.winnerSessionId === state.sessionId ? "win" : "lose");
T99.Storage.recordBestScore("online1v1", online1v1Score.score);
}
}
}
function startOnline1v1Prompt(msg) {
var pool = T99.PROMPTS[msg.category] || T99.PROMPTS[0];
var prompt = pool[msg.index % pool.length];
online1v1Prompt = msg;
online1v1Session = new T99.TypingSession(prompt);
online1v1Keys = 0;
online1v1Misses = 0;
online1v1StartedAt = Date.now();
if ($("o1-prompt")) {
$("o1-prompt").innerHTML = promptHtml(prompt.text);
$("o1-kana").textContent = prompt.kana;
renderOnline1v1Romaji();
}
}
function flashOnlineMiss(id) {
var el = $(id);
if (!el) return;
el.classList.remove("romaji-miss");
void el.offsetWidth;
el.classList.add("romaji-miss");
setTimeout(function () { el.classList.remove("romaji-miss"); }, 220);
}
function renderOnline1v1Romaji() {
if (!online1v1Session || !$("o1-romaji")) return;
var d = online1v1Session.display();
$("o1-romaji").innerHTML =
'<span class="typed">' + escapeHtml(d.typed) + '</span>' +
'<span class="current">' + escapeHtml(d.current) + '</span>' +
'<span class="rest">' + escapeHtml(d.rest) + "</span>";
}
function online1v1Keydown(e) {
if (!online1v1 || online1v1.state !== "playing" || !online1v1Session) return;
if (e.key === " " || e.code === "Space") {
e.preventDefault();
if (!e.repeat) { playSe("strategy"); online1v1.skip(); }
return;
}
if (e.key.length !== 1) return;
online1v1Keys += 1; online1v1TotalKeys = (online1v1TotalKeys || 0) + 1;
var ok = online1v1Session.input(e.key);
if (ok) { online1v1Score.correctKey(); playSe("key", { combo: online1v1Score.combo }); }
else { flashOnlineMiss("o1-romaji"); playSe("miss"); }
if (!ok) { online1v1Misses += 1; online1v1TotalMisses = (online1v1TotalMisses || 0) + 1; }
renderOnline1v1Romaji();
if (online1v1Session.done) {
online1v1Score.promptComplete();
var d = online1v1Session.display();
online1v1.completePrompt(online1v1Prompt.promptId, online1v1Keys,
online1v1Misses, Date.now() - online1v1StartedAt, d.guideLength);
online1v1Session = null;
}
}
function cancelOnline1v1() {
document.removeEventListener("keydown", online1v1Keydown);
if (online1v1) { online1v1.cancel(); online1v1 = null; }
online1v1Session = null;
T99.Audio.setScene("title");
backToTitleFromOnline();
}

/* ===== カスタムルーム画面 =====
   表示と入力だけを担当。部屋・設定・HP・勝敗はサーバー側で管理される。 */
var customRoom = null;
var crSession = null; var crPendingPrompt = null;
var crPrompt = null;
var crKeys = 0;
var crMisses = 0;
var crStartedAt = 0;
var crStrategy = "random";
var crTargetId = null;
var crHideRoomId = false;
var crLastAttackSeen = null; /* 攻撃SEを1回だけ鳴らすための既読管理 */

function showRoomCreate() {
showOnlineScreen(
'<div class="online-lobby">' +
'<h2 class="online-title">カスタムルームを作成</h2>' +
'<div class="room-form">' +
'<label>ルーム名 <input id="cr-room-name" type="text" maxlength="30" value="' + escapeHtml(profile.name) + 'のルーム"></label>' +
'<label>パスワード（任意） <input id="cr-password" type="text" maxlength="30" placeholder="空欄でなし"></label>' +
'</div>' +
'<div class="online-status" id="cr-create-status"></div>' +
'<button id="btn-cr-create-go" class="btn btn-main" type="button">作成する</button> ' +
'<button id="btn-cr-create-cancel" class="btn" type="button">キャンセル</button>' +
"</div>"
);
$("btn-cr-create-cancel").addEventListener("click", backToTitleFromOnline);
$("btn-cr-create-go").addEventListener("click", function () {
var roomName = $("cr-room-name").value.trim() || "カスタムルーム";
var password = $("cr-password").value;
$("cr-create-status").textContent = "作成中…";
T99.CustomRoomClient.createRoom(roomName, null, password).then(function (res) {
if (!res.ok) {
$("cr-create-status").textContent = res.reason || "作成できませんでした";
return;
}
enterCustomRoom(res.roomId, password, false);
});
});
}
function showRoomJoin(prefillRoomId) {
showOnlineScreen(
'<div class="online-lobby">' +
'<h2 class="online-title">カスタムルームに参加</h2>' +
'<div class="room-form">' +
'<label>ルームID（6桁） <input id="cr-join-id" type="text" maxlength="6" value="' + escapeHtml(prefillRoomId || "") + '" placeholder="ABC123"></label>' +
'<label>パスワード（設定されている場合） <input id="cr-join-password" type="text" maxlength="30"></label>' +
'<label><input id="cr-join-spectator" type="checkbox"> 観戦で参加する</label>' +
'</div>' +
'<div class="online-status" id="cr-join-status"></div>' +
'<button id="btn-cr-join-go" class="btn btn-main" type="button">参加する</button> ' +
'<button id="btn-cr-join-cancel" class="btn" type="button">キャンセル</button>' +
"</div>"
);
$("btn-cr-join-cancel").addEventListener("click", backToTitleFromOnline);
$("btn-cr-join-go").addEventListener("click", function () {
var roomId = $("cr-join-id").value.trim().toUpperCase();
if (!/^[A-Z0-9]{6}$/.test(roomId)) {
$("cr-join-status").textContent = "ルームIDは6桁の英数字です";
return;
}
enterCustomRoom(roomId, $("cr-join-password").value, $("cr-join-spectator").checked);
});
}
function enterCustomRoom(roomId, password, spectator) {
showOnlineScreen(
'<div class="online-lobby">' +
'<h2 class="online-title" id="cr-title">カスタムルーム</h2>' +
'<div class="online-status" id="cr-status">サーバーへ接続中…</div>' +
'<div class="cr-room-id-row" id="cr-room-id-row">ルームID: <strong id="cr-room-id">------</strong> ' +
'<button id="btn-cr-copy-id" class="btn btn-small" type="button">IDをコピー</button> ' +
'<button id="btn-cr-copy-link" class="btn btn-small" type="button">招待リンクをコピー</button> ' +
'<button id="btn-cr-hide-id" class="btn btn-small" type="button">IDを隠す</button></div>' +
'<div class="cr-meta" id="cr-meta"></div>' +
'<div id="cr-members" class="online-participants"></div>' +
'<div id="cr-settings" class="room-form hidden"></div>' +
'<div id="cr-battle" class="hidden">' +
'<header class="hud-top">' +
'<div class="hud-item"><span class="hud-label">残り</span><span id="cr-alive" class="hud-value">-</span><span class="hud-unit">人</span></div>' +
'<div class="hud-item"><span class="hud-label">残り時間</span><span id="cr-time" class="hud-value">-</span></div>' +
'<div class="hud-item"><span class="hud-label">KO</span><span id="cr-ko" class="hud-value">0</span></div>' +
'<div class="hud-item"><span class="hud-label">スコア</span><span id="cr-score" class="hud-value">0</span></div>' +
'<div class="hud-item hud-phase"><span id="cr-phase" class="phase-badge">カスタムルーム</span></div>' +
'<button id="btn-cr-leave-battle" class="btn btn-small" type="button">退出</button>' +
'</header>' +
'<main class="battle-layout">' +
'<aside id="cr-panel-left" class="side-panel" aria-label="対戦相手（左）"></aside>' +
'<div class="center-panel">' +
'<div id="cr-countdown" class="countdown hidden"></div>' +
'<div id="cr-spectate-banner" class="cr-spectate-banner hidden">観戦モード（攻撃できません）</div>' +
'<div class="target-card">' +
'<div class="target-head"><span class="target-label">ターゲット</span>' +
'<span id="cr-target-name" class="target-name">---</span>' +
'<span id="cr-target-hp-text" class="target-hp-text"></span></div>' +
'<div class="bar bar-target"><div id="cr-target-hp-bar" class="bar-fill" style="width:0%"></div></div>' +
'</div>' +
'<div class="prompt-box" id="cr-prompt-box"><div id="cr-prompt" class="prompt-text"></div>' +
'<div id="cr-kana" class="prompt-kana"></div>' +
'<div id="cr-romaji" class="prompt-romaji"></div>' +
'<div class="bar bar-time"><div id="cr-progress-bar" class="bar-fill" style="width:0%"></div></div>' +
'<button id="btn-cr-skip" class="skip-button" type="button" title="HPを消費して次の問題へ（Spaceキーでも可）">スキップ ⏭ <small>Space</small></button>' +
'</div>' +
'<div class="strategy-bar" id="cr-strategy">' +
'<div class="strategy-buttons" role="group" aria-label="戦略切り替え">' +
'<button class="chip" data-cr-strategy="random" type="button">← ランダム</button>' +
'<button class="chip" data-cr-strategy="counter" type="button">↑ カウンター</button>' +
'<button class="chip" data-cr-strategy="finisher" type="button">↓ とどめ狙い</button>' +
'<button class="chip" data-cr-strategy="strong" type="button">→ 強者狙い</button>' +
'</div><div id="cr-strategy-mode" class="strategy-mode"></div></div>' +
'<div class="player-status">' +
'<div class="status-row"><span id="cr-my-name" class="player-name-display">YOU</span>' +
'<span class="combo-wrap"><span id="cr-combo" class="combo">0</span> COMBO</span>' +
'<button id="btn-cr-spectate" class="btn btn-small hidden" type="button">観戦する</button></div>' +
'<div class="bar bar-hp" id="cr-my-hp-wrap"><div id="cr-my-hp-bar" class="bar-fill" style="width:100%"></div></div>' +
'<div class="status-row small"><span>HP <span id="cr-my-hp-text">- / -</span></span></div>' +
'</div>' +
'<div id="cr-attack" class="battle-log" aria-live="polite"></div>' +
'</div>' +
'<aside id="cr-panel-right" class="side-panel" aria-label="対戦相手（右）"></aside>' +
'</main>' +
'<footer class="hud-bottom"><div id="cr-target-info" class="target-info"></div></footer>' +
'</div>' +
'<div id="cr-result" class="o1-result hidden"></div>' +
'<div class="cr-actions" id="cr-actions">' +
'<button id="btn-cr-start" class="btn btn-main hidden" type="button">対戦開始</button> ' +
'<button id="btn-cr-lock" class="btn hidden" type="button">参加受付停止</button> ' +
'<button id="btn-cr-leave" class="btn" type="button">退出</button>' +
'</div></div>'
);
customRoomScore = makeScoreTracker(); customRoomScoreSaved = false; crLastAttackSeen = null;
customRoom = new T99.CustomRoomClient({ onUpdate: renderCustomRoom, onPrompt: startCustomRoomPrompt });
crHideRoomId = false;
$("btn-cr-copy-id").addEventListener("click", function () { copyText(customRoom.roomId); });
$("btn-cr-copy-link").addEventListener("click", function () {
copyText(T99.customRoomInviteUrl(customRoom.roomId));
});
$("btn-cr-hide-id").addEventListener("click", function () {
crHideRoomId = !crHideRoomId;
$("btn-cr-hide-id").textContent = crHideRoomId ? "IDを表示" : "IDを隠す";
renderCustomRoom(customRoom);
});
$("btn-cr-start").addEventListener("click", function () { customRoom.start(); });
$("btn-cr-lock").addEventListener("click", function () {
var locked = customRoom.state && customRoom.state.locked;
customRoom.setLocked(!locked);
});
$("btn-cr-leave").addEventListener("click", leaveCustomRoom);
$("btn-cr-leave-battle").addEventListener("click", leaveCustomRoom);
$("btn-cr-skip").addEventListener("click", function () { this.blur(); playSe("strategy"); customRoom.skip(); });
$("btn-cr-spectate").addEventListener("click", function () { customRoom.spectate(); });
document.querySelectorAll("[data-cr-strategy]").forEach(function (btn) {
btn.addEventListener("click", function () {
crStrategy = btn.getAttribute("data-cr-strategy");
crTargetId = null;
btn.blur();
renderCustomRoom(customRoom);
});
});
document.addEventListener("keydown", customRoomKeydown);
customRoom.join(roomId, profile.name, profile.onlinePlayerId, password, spectator);
}
function copyText(text) {
if (navigator.clipboard && navigator.clipboard.writeText) {
navigator.clipboard.writeText(text);
}
}
function leaveCustomRoom() {
document.removeEventListener("keydown", customRoomKeydown);
if (customRoom) { customRoom.leave(); customRoom = null; }
crSession = null;
T99.Audio.setScene("title");
backToTitleFromOnline();
}
function crSettingsText(s) {
var category = ["短文のみ", "中程度のみ", "長文のみ", "超長文のみ"][s.category] || "全カテゴリ";
return "最大" + s.maxPlayers + "人 ／ 初期HP" + s.initialHp +
" ／ 制限時間" + Math.round(s.timeLimitSec / 60) + "分 ／ " + difficultyLabel(s.difficulty) +
" ／ " + category + " ／ スキップ" + (s.allowSkip ? "可（HP-" + s.skipCostHp + "）" : "禁止") +
" ／ ペースアップ" + (s.paceUp ? "ON" : "OFF") +
" ／ 観戦" + (s.allowSpectate ? "可" : "不可");
}
function renderCustomRoom(client) {
if (!$("cr-status")) return;
if (client.kicked) {
$("cr-status").textContent = "ホストにキックされました。タイトルへ戻ります…";
if (!renderCustomRoom._kickTimer) {
renderCustomRoom._kickTimer = setTimeout(function () {
renderCustomRoom._kickTimer = null;
leaveCustomRoom();
}, 2000);
}
return;
}
if (client.error) { $("cr-status").textContent = client.error; }
var st = client.state;
var inBattle = st && (st.phase === "playing" || st.phase === "countdown");
$("cr-room-id").textContent = (crHideRoomId || inBattle) ? "******" : (client.roomId || "------");
if (!st) {
if (!client.error) $("cr-status").textContent = client.connected ? "入室中…" : "オンラインサービス未接続";
return;
}
$("cr-title").textContent = st.roomName;
var host = st.members.find(function (m) { return m.isHost; });
var statusText = {
waiting: "待機中", countdown: "開始まで " + client.countdown + " 秒",
playing: "対戦中", finished: "試合終了"
}[st.phase] || st.phase;
if (!client.error) $("cr-status").textContent = statusText + (st.locked ? "（参加受付停止中）" : "");
if (st.phase === "playing") {
unlockAudio();
window._crInit = false;
if (!window._crStarted) { window._crStarted = true; playSe("count", { go: true }); }
if (crPendingPrompt && !crSession) { var _pp=crPendingPrompt; crPendingPrompt=null; startCustomRoomPrompt(_pp); }
var aliveNow = st.battle ? st.battle.players.filter(function (p) { return p.hp > 0; }).length : st.playerCount;
T99.Audio.setScene(onlineBattleScene(aliveNow, st.battle ? st.battle.remainingSec : null));
} else if (st.phase === "waiting" || st.phase === "countdown") {
if (st.phase === "countdown" && client.countdown != null && window._crCd !== client.countdown) { window._crCd = client.countdown; if (client.countdown >= 1 && client.countdown <= 5) playSe("count"); }
if (st.phase === "waiting") { window._crCd = null; window._crStarted = false; }
if (st.phase === "countdown" && !window._crInit) { window._crInit = true; window._crStarted = false;
  if (window._crTimer) clearInterval(window._crTimer);
  ["cr-prompt","cr-kana","cr-romaji","cr-attack"].forEach(function(id){ var el=$(id); if(el) el.innerHTML=""; });
  var _b=$("cr-progress-bar"); if(_b) _b.style.width="0%";
  crStrategy="random"; crTargetId=null; client.lastAttack=null; crLastAttackSeen=null; }
T99.Audio.setScene("title");
}
$("btn-cr-leave").textContent = st.phase === "playing" ? "対戦から退出" :
st.phase === "finished" ? "タイトルへ" : "退出";
$("cr-meta").innerHTML =
'<div class="cr-settings-cards">' +
'<div class="cr-settings-card"><span>参加</span>' + st.playerCount + "/" + st.settings.maxPlayers + "人</div>" +
'<div class="cr-settings-card"><span>ホスト</span>' + escapeHtml(host ? host.name : "-") + "</div>" +
'<div class="cr-settings-card"><span>初期HP</span>' + st.settings.initialHp + "</div>" +
'<div class="cr-settings-card"><span>制限時間</span>' + Math.round(st.settings.timeLimitSec / 60) + "分</div>" +
'<div class="cr-settings-card"><span>難易度</span>' + difficultyLabel(st.settings.difficulty) + "</div>" +
'<div class="cr-settings-card"><span>問題</span>' + (["短文のみ","中程度のみ","長文のみ","超長文のみ"][st.settings.category] || "全カテゴリ") + "</div>" +
'<div class="cr-settings-card"><span>スキップ</span>' + (st.settings.allowSkip ? "可（HP-" + st.settings.skipCostHp + "）" : "禁止") + "</div>" +
'<div class="cr-settings-card"><span>ペースアップ</span>' + (st.settings.paceUp ? "ON" : "OFF") + "</div>" +
'<div class="cr-settings-card"><span>観戦</span>' + (st.settings.allowSpectate ? "可" : "不可") + "</div>" +
(st.hasPassword ? '<div class="cr-settings-card"><span>パスワード</span>あり</div>' : "") +
"</div>";
var isHost = client.isHost();
$("cr-members").innerHTML = st.members.map(function (m) {
var label = escapeHtml(m.name) + (m.isHost ? "（ホスト）" : "") +
(m.spectator ? "（観戦）" : "") + (m.connected ? "" : "（切断中）");
var kick = (isHost && !m.isHost && st.phase === "waiting") ?
' <button class="btn btn-small" data-cr-kick="' + m.sessionId + '" type="button">キック</button>' : "";
return '<span class="online-participant">' + label + kick + "</span>";
}).join("") || '<p class="empty-note">参加者はまだいません</p>';
document.querySelectorAll("[data-cr-kick]").forEach(function (btn) {
btn.addEventListener("click", function () {
customRoom.kick(btn.getAttribute("data-cr-kick"));
});
});
/* ホスト用ボタンと設定フォーム */
$("btn-cr-start").classList.toggle("hidden", !(isHost && st.phase === "waiting"));
$("btn-cr-start").disabled = st.playerCount < 2;
$("btn-cr-lock").classList.toggle("hidden", !(isHost && st.phase === "waiting"));
$("btn-cr-lock").textContent = st.locked ? "参加受付を再開" : "参加受付停止";
var settingsEl = $("cr-settings");
if (isHost && st.phase === "waiting") {
if (settingsEl.classList.contains("hidden")) {
settingsEl.classList.remove("hidden");
settingsEl.innerHTML = crSettingsFormHtml(st.settings);
$("btn-cr-settings-apply").addEventListener("click", applyCustomRoomSettings);
}
} else {
settingsEl.classList.add("hidden");
}
/* 対戦表示 */
var battle = st.battle;
var crInBattle = st.phase === "playing" || st.phase === "countdown";
var crFinished = st.phase === "finished" || !!client.result;
if (st.phase === "waiting" && !client.result) { var _r=$("cr-result"); if(_r){_r.classList.add("hidden");_r.innerHTML="";} $("cr-battle").classList.add("hidden"); }
$("cr-room-id-row").classList.toggle("hidden", crInBattle || crFinished);
$("cr-members").classList.toggle("hidden", crInBattle || crFinished);
$("cr-meta").classList.toggle("hidden", crInBattle || crFinished);
/* 対戦中はCPU戦と同じくバトル画面だけを表示する（待機室UIを混在させない） */
$("cr-title").classList.toggle("hidden", crInBattle);
$("cr-status").classList.toggle("hidden", crInBattle);
if ($("cr-actions")) $("cr-actions").classList.toggle("hidden", crInBattle);
if (crFinished) {
$("cr-battle").classList.add("hidden");
$("btn-cr-start").classList.add("hidden");
$("btn-cr-lock").classList.add("hidden");
$("cr-settings").classList.add("hidden");
}
if (battle && (st.phase === "playing" || st.phase === "countdown")) {
$("cr-battle").classList.remove("hidden");
var alive = battle.players.filter(function (p) { return p.hp > 0; }).length;
$("cr-alive").textContent = alive;
if (battle.remainingSec !== null) {
var m = Math.floor(battle.remainingSec / 60), sec = battle.remainingSec % 60;
$("cr-time").textContent = m + ":" + (sec < 10 ? "0" : "") + sec;
}
/* 表示上のターゲット: 手動選択が有効ならそれ、生存相手が1人ならその相手。
   3人以上の自動戦略はサーバーが攻撃時に決めるため、ここでは断定しない。 */
var _opponents = battle.players.filter(function(p){return p.sessionId!==client.sessionId;});
var _aliveOpponents = _opponents.filter(function(p){return p.hp>0;});
var _manualTarget = (crStrategy === "manual" && crTargetId)
? _aliveOpponents.find(function(p){return p.sessionId===crTargetId;}) : null;
if (crStrategy === "manual" && !_manualTarget) { crStrategy = "random"; crTargetId = null; }
var _displayTarget = _manualTarget || (_aliveOpponents.length === 1 ? _aliveOpponents[0] : null);
var _cards = _opponents.map(function (p) {
var pct = Math.max(0, Math.min(100, p.hp / st.settings.initialHp * 100));
var hpClass = p.hp <= 0 ? "" : pct <= 28 ? " hp-low" : pct <= 55 ? " hp-mid" : "";
return '<div class="cpu-card' + hpClass + (_displayTarget && _displayTarget.sessionId===p.sessionId?' targeted':'') + (p.hp<=0?' dead':'') + '" data-cr-target="' + p.sessionId + '" title="' + escapeHtml(p.name) + '">' +
'<div class="cpu-name">' + escapeHtml(p.name) + '</div>' +
'<div class="cpu-hp"><div class="cpu-hp-fill" style="width:' + pct + '%"></div></div>' +
'<div class="cpu-meta"><span>' + (p.hp<=0 ? "脱落" : "KO " + (p.ko||0)) + '</span><span>' + (p.hp<=0 ? "脱落" : Math.ceil(p.hp)) + '</span></div></div>';
});
var _half = Math.min(49,_cards.length);
var _cols = 5;
$("cr-panel-left").style.gridTemplateColumns="repeat("+_cols+",1fr)";
$("cr-panel-right").style.gridTemplateColumns="repeat("+_cols+",1fr)";
$("cr-panel-left").innerHTML = _cards.slice(0,_half).join("");
$("cr-panel-right").innerHTML = _cards.slice(_half).join("");
document.querySelectorAll("[data-cr-target]").forEach(function (btn) {
btn.addEventListener("click", function () {
var _id = btn.getAttribute("data-cr-target");
var _p = battle.players.find(function(p){return p.sessionId===_id;});
if (!_p || _p.hp <= 0) return;
crTargetId = _id;
crStrategy = "manual";
renderCustomRoom(customRoom);
});
});
var me = battle.players.find(function (p) { return p.sessionId === client.sessionId; });
var myMember = st.members.find(function (m) { return m.sessionId === client.sessionId; });
$("cr-spectate-banner").classList.toggle("hidden",
!(myMember && myMember.spectator));
/* カウントダウン中は問題を見せず、中央に数字だけを出す */
var _cd = $("cr-countdown");
if (_cd) {
_cd.classList.toggle("hidden", st.phase !== "countdown");
_cd.textContent = st.phase === "countdown" ? String(client.countdown || "") : "";
}
var _strategyNames = { random:"ランダム", counter:"カウンター", finisher:"とどめ狙い", strong:"強者狙い", manual:"手動ターゲット" };
if ($("cr-strategy-mode")) $("cr-strategy-mode").textContent =
crStrategy === "manual" && _displayTarget ? "手動ターゲット中（Esc／戦略ボタンで自動戦略へ）"
: "自動：" + (_strategyNames[crStrategy] || crStrategy);
if ($("cr-target-name")) {
if (_displayTarget) {
$("cr-target-name").textContent = _displayTarget.name;
$("cr-target-hp-text").textContent = "HP " + Math.ceil(_displayTarget.hp) + " / " + st.settings.initialHp;
$("cr-target-hp-bar").style.width = Math.max(0, Math.min(100, _displayTarget.hp / st.settings.initialHp * 100)) + "%";
$("cr-target-info").innerHTML = "ターゲット情報：<b>" + escapeHtml(_displayTarget.name) + "</b>" +
"　KO <b>" + (_displayTarget.ko||0) + "</b>　戦略 <b>" + escapeHtml(_strategyNames[crStrategy] || crStrategy) + "</b>";
} else {
$("cr-target-name").textContent = "自動選択（" + (_strategyNames[crStrategy] || crStrategy) + "）";
$("cr-target-hp-text").textContent = "";
$("cr-target-hp-bar").style.width = "0%";
$("cr-target-info").innerHTML = "ターゲットは攻撃時に戦略「<b>" + escapeHtml(_strategyNames[crStrategy] || crStrategy) + "</b>」で決まります（カードクリックで手動選択）";
}
}
if (me) {
$("cr-combo").textContent = me.combo;
$("cr-score").textContent = customRoomScore.score;
if ($("cr-ko")) $("cr-ko").textContent = me.ko || 0;
if ($("cr-my-name")) $("cr-my-name").textContent = me.name;
var _myPct = Math.max(0, Math.min(100, me.hp / st.settings.initialHp * 100));
if ($("cr-my-hp-bar")) $("cr-my-hp-bar").style.width = _myPct + "%";
if ($("cr-my-hp-wrap")) $("cr-my-hp-wrap").classList.toggle("low", _myPct <= 28);
if ($("cr-my-hp-text")) $("cr-my-hp-text").textContent = Math.ceil(me.hp) + " / " + st.settings.initialHp;
var _skipBtn = $("btn-cr-skip");
if (_skipBtn) _skipBtn.disabled = st.phase !== "playing" || !st.settings.allowSkip ||
me.hp <= st.settings.skipCostHp || !!(myMember && myMember.spectator);
$("btn-cr-spectate").classList.toggle("hidden", !(me.hp <= 0 && st.phase === "playing"));
}
}
if (client.lastAttack && st.phase === "playing") {
$("cr-attack").textContent = client.lastAttack.from === client.sessionId ?
"攻撃！ " + client.lastAttack.damage + " ダメージ" : "被弾！ " + client.lastAttack.damage + " ダメージ";
if (client.lastAttack !== crLastAttackSeen) {
crLastAttackSeen = client.lastAttack;
var crHits = client.lastAttack.hits || [];
var crKo = crHits.some(function (h) { return h.hp <= 0; });
if (client.lastAttack.from === client.sessionId) playSe(crKo ? "ko" : "attack");
else if (crHits.some(function (h) { return h.sessionId === client.sessionId; })) playSe("hurt");
}
}
if (client.result && st.phase !== "playing") {
var r = client.result;
var el = $("cr-result");
var _meIdx = (r.players||[]).findIndex(function(p){return p.sessionId===client.sessionId;});
var _me = _meIdx>=0 ? r.players[_meIdx] : {};
r.rank = _meIdx>=0 ? _meIdx+1 : null; r.koCount=_me.ko; r.maxCombo=_me.maxCombo; r.speed=_me.speed; r.accuracy=_me.accuracy; r.survivalSec=_me.survivalSec;
$("btn-cr-leave").classList.add("hidden");
$("cr-status").textContent = "試合終了";
el.classList.remove("hidden");
el.innerHTML = '<div class="result-wrap">' +
'<div class="result-title">' + (r.draw ? "引き分け" : (r.winnerSessionId === client.sessionId ? "優勝！" : "敗北")) + '</div>' +
'<div class="result-rank"><span>' + (r.rank != null ? r.rank : "-") + '</span><span class="result-rank-unit">位</span><span class="result-rank-total">/ ' + st.playerCount + '人</span></div>' +
'<dl class="result-stats">' +
'<div><dt>KO数</dt><dd>' + (r.koCount != null ? r.koCount : "記録なし") + '</dd></div>' +
'<div><dt>最大コンボ</dt><dd>' + (r.maxCombo != null ? r.maxCombo : "記録なし") + '</dd></div>' +
'<div><dt>タイピング速度</dt><dd>' + (r.speed != null ? r.speed + " 打/分" : "記録なし") + '</dd></div>' +
'<div><dt>正確率</dt><dd>' + (r.accuracy != null ? r.accuracy + "%" : "記録なし") + '</dd></div>' +
'<div><dt>生存時間</dt><dd>' + (r.survivalSec != null ? Math.floor(r.survivalSec/60) + ":" + ("0"+(r.survivalSec%60)).slice(-2) : "記録なし") + '</dd></div>' +
'</dl>' +
'<div class="result-score-area"><div class="result-score-main"><div class="result-score-label">スコア</div>' +
'<div class="result-score-value">' + customRoomScore.score + ' 点</div></div></div>' +
'<div class="result-buttons">' +
'<button id="btn-cr-share-x" class="btn" type="button">Xで結果を共有</button>' +
'<button id="btn-cr-back-room" class="btn btn-main" type="button">ルームに戻る</button>' +
'<button id="btn-cr-exit-title" class="btn" type="button">退出してタイトルへ</button>' +
'</div></div>';
var bx=$("btn-cr-share-x"); if(bx) bx.addEventListener("click",function(){global.open("https://x.com/intent/post?text="+encodeURIComponent("TYPING 99 カスタムルームで"+(r.rank!=null?r.rank+"位":"試合終了")+"！ スコア"+customRoomScore.score+"点"),"_blank","noopener");});
var bb=$("btn-cr-back-room"); if(bb) bb.addEventListener("click",function(){$("btn-cr-leave").classList.remove("hidden");client.result=null;customRoomScoreSaved=false;customRoomScore=makeScoreTracker();crSession=null;crPendingPrompt=null;["cr-prompt","cr-kana","cr-romaji","cr-attack"].forEach(function(id){var e=$(id);if(e)e.innerHTML="";});T99.Audio.setScene("title");var el2=$("cr-result");el2.classList.add("hidden");el2.innerHTML="";$("cr-battle").classList.add("hidden");renderCustomRoom(client);});
var be=$("btn-cr-exit-title"); if(be) be.addEventListener("click",leaveCustomRoom);
T99.Audio.setScene(r.draw ? "title" : r.winnerSessionId === client.sessionId ? "win" : "lose");
if (!customRoomScoreSaved) {
customRoomScoreSaved = true;
if (!r.draw) playSe(r.winnerSessionId === client.sessionId ? "win" : "lose");
var rec2 = T99.Storage.recordBestScore("custom", customRoomScore.score);
el.querySelector(".result-score-area").innerHTML += '<div class="result-score-sub">カスタム自己ベスト ' + rec2.best + " 点</div>";
}
}
document.querySelectorAll("[data-cr-strategy]").forEach(function (btn) {
btn.classList.toggle("active", btn.getAttribute("data-cr-strategy") === crStrategy);
});
}
function crSettingsFormHtml(s) {
function num(id, label, value, min, max) {
return '<label>' + label + ' <input id="' + id + '" type="number" min="' + min +
'" max="' + max + '" value="' + value + '"></label>';
}
return "<h3>ルーム設定（ホスト）</h3>" +
num("crs-max", "最大参加人数（2〜99）", s.maxPlayers, 2, 99) +
num("crs-hp", "初期HP（100〜300）", s.initialHp, 100, 300) +
num("crs-time", "制限時間（分 1〜10）", Math.round(s.timeLimitSec / 60), 1, 10) +
'<label>難易度 <select id="crs-diff">' +
'<option value="easy"' + (s.difficulty === "easy" ? " selected" : "") + '>かんたん</option>' +
'<option value="normal"' + (s.difficulty === "normal" ? " selected" : "") + '>ふつう</option>' +
'<option value="hard"' + (s.difficulty === "hard" ? " selected" : "") + '>つよい</option></select></label>' +
'<label>問題カテゴリ <select id="crs-cat">' +
'<option value="-1"' + (s.category === -1 ? " selected" : "") + '>全カテゴリ</option>' +
'<option value="0"' + (s.category === 0 ? " selected" : "") + '>短文のみ</option>' +
'<option value="1"' + (s.category === 1 ? " selected" : "") + '>中程度のみ</option>' +
'<option value="2"' + (s.category === 2 ? " selected" : "") + '>長文のみ</option>' +
'<option value="3"' + (s.category === 3 ? " selected" : "") + '>超長文のみ</option></select></label>' +
'<label><input id="crs-skip" type="checkbox"' + (s.allowSkip ? " checked" : "") + '> スキップ許可</label>' +
num("crs-skipcost", "スキップHP消費", s.skipCostHp, 0, 50) +
'<label><input id="crs-pace" type="checkbox"' + (s.paceUp ? " checked" : "") + '> ペースアップ</label>' +
'<label><input id="crs-spectate" type="checkbox"' + (s.allowSpectate ? " checked" : "") + '> 観戦許可</label>' +
'<label>パスワード（空欄でなし） <input id="crs-password" type="text" maxlength="30"></label>' +
'<button id="btn-cr-settings-apply" class="btn" type="button">設定を反映</button>';
}
function applyCustomRoomSettings() {
customRoom.updateSettings({
maxPlayers: Number($("crs-max").value),
initialHp: Number($("crs-hp").value),
timeLimitSec: Number($("crs-time").value) * 60,
difficulty: $("crs-diff").value,
category: Number($("crs-cat").value),
allowSkip: $("crs-skip").checked,
skipCostHp: Number($("crs-skipcost").value),
paceUp: $("crs-pace").checked,
allowSpectate: $("crs-spectate").checked
}, null, $("crs-password").value);
}
function startCustomRoomPrompt(msg) {
if (!customRoom || !customRoom.state || customRoom.state.phase !== "playing") { crPendingPrompt = msg; return; }
var pool = T99.PROMPTS[msg.category] || T99.PROMPTS[0];
var prompt = pool[msg.index % pool.length];
crPrompt = msg;
crSession = new T99.TypingSession(prompt);
crKeys = 0;
crMisses = 0;
crStartedAt = Date.now();
var _len = crSession.guideLength ? crSession.guideLength() : 10;
var _limit = Math.min(26, Math.max(3.5, _len * 0.62)) * 1000;
if (window._crTimer) clearInterval(window._crTimer);
window._crTimer = setInterval(function(){
  var bar=$("cr-progress-bar"); if(!bar||!crSession){clearInterval(window._crTimer);return;}
  var remain=_limit-(Date.now()-crStartedAt);
  bar.style.width=Math.max(0,remain/_limit*100)+"%";
  bar.parentElement.classList.toggle("danger",remain<_limit*0.3);
  if(remain<=0){clearInterval(window._crTimer); if(customRoom) customRoom.skip();}
},50);
if ($("cr-prompt")) {
$("cr-prompt").innerHTML = promptHtml(prompt.text);
$("cr-kana").textContent = prompt.kana;
var _box = $("cr-prompt-box");
if (_box) {
var _gl = crSession.guideLength();
_box.className = "prompt-box" + (_gl > 55 ? " len-xlong" : _gl > 30 ? " len-long" : _gl > 14 ? " len-medium" : "");
}
renderCustomRoomRomaji();
}
}
function renderCustomRoomRomaji() {
if (!crSession || !$("cr-romaji")) return;
var d = crSession.display();
$("cr-romaji").innerHTML =
'<span class="typed">' + escapeHtml(d.typed) + '</span>' +
'<span class="current">' + escapeHtml(d.current) + '</span>' +
'<span class="rest">' + escapeHtml(d.rest) + "</span>";
/* 青ゲージは入力タイマー専用。入力進捗で幅を変えない */
}
function customRoomKeydown(e) {
if (!customRoom || !customRoom.state || customRoom.state.phase !== "playing") return;
var strategies = { ArrowLeft: "random", ArrowUp: "counter", ArrowDown: "finisher", ArrowRight: "strong" };
if (strategies[e.key]) {
e.preventDefault();
crStrategy = strategies[e.key];
crTargetId = null;
renderCustomRoom(customRoom);
return;
}
if (e.key === "Escape") { crStrategy = "random"; crTargetId = null; renderCustomRoom(customRoom); return; }
if (!crSession) return;
if (e.key === " " || e.code === "Space") {
e.preventDefault();
if (!e.repeat) { playSe("strategy"); customRoom.skip(); }
return;
}
if (e.key.length !== 1) return;
crKeys += 1;
var ok = crSession.input(e.key);
if (ok) { customRoomScore.correctKey(); playSe("key", { combo: customRoomScore.combo }); }
else { flashOnlineMiss("cr-romaji"); playSe("miss"); }
if (!ok) crMisses += 1;
renderCustomRoomRomaji();
if (crSession.done) {
customRoomScore.promptComplete();
var d = crSession.display();
customRoom.completePrompt(crPrompt.promptId, crKeys, crMisses,
Date.now() - crStartedAt, d.guideLength, crStrategy, crTargetId);
crSession = null;
}
}

/* 入力不要な句読点・記号を薄いグレーで表示する（表示のみ、判定は変更しない） */
function promptHtml(text) {
return escapeHtml(text).replace(/[、。！？…・「」『』（）]/g, function (ch) {
return '<span class="punct">' + ch + "</span>";
});
}

/* ===== スコアシステム =====
   正しい入力1打10点／問題完走100点／10コンボ達成50点／KO500点。
   ミス・スキップは加点なし。コンボボーナスは同じ達成条件で重複加算しない。
   スコアはHP・攻撃力に影響しない。 */
function makeScoreTracker() {
return {
score: 0,
awardedComboMilestones: {},
correctKey: function () { this.score += 10; },
promptComplete: function () { this.score += 100; },
comboReached: function (combo) {
var milestone = Math.floor(combo / 10) * 10;
if (milestone >= 10 && !this.awardedComboMilestones[milestone]) {
this.awardedComboMilestones[milestone] = true;
this.score += 50;
}
},
ko: function () { this.score += 500; }
};
}
var scoreTracker = makeScoreTracker();
var online1v1Score = makeScoreTracker();
var online1v1ScoreSaved = false;
var customRoomScoreSaved = false;
var customRoomScore = makeScoreTracker();

function formatDate(iso) {
var d = new Date(iso);
if (isNaN(d)) return iso;
function z(n) { return (n < 10? "0": "") + n;}
return d.getFullYear() + "/" + z(d.getMonth() + 1) + "/" + z(d.getDate()) +
" " + z(d.getHours()) + ":" + z(d.getMinutes());
}

/* ランキング画面: ローカル / CPU戦全国 / オンライン戦全国 を分けて表示 */
function showRanking(tab) {
tab = tab || "local";
var tabs = [["local", "ローカル"], ["cpu", "CPU戦 全国"], ["online", "オンライン戦 全国"]];
var html = "<h2>ランキング</h2>" + '<div class="rank-tabs">' + tabs.map(function (t) {
return '<button class="btn btn-small rank-tab' + (t[0] === tab ? " active" : "") +
'" data-rank-tab="' + t[0] + '" type="button">' + t[1] + "</button>";
}).join("") + "</div>" + '<div id="rank-body"></div>';
openModal(html);
Array.prototype.forEach.call(document.querySelectorAll("[data-rank-tab]"), function (btn) {
btn.addEventListener("click", function () { showRanking(btn.getAttribute("data-rank-tab")); });
});
var body = $("rank-body");
if (tab === "local") { renderLocalRanking(body); return; }
renderNationalRanking(body, tab);
}
/* 難易度の表示名（内部データ easy/normal/hard は変更しない） */
function difficultyLabel(difficulty) {
return { easy: "かんたん", normal: "ふつう", hard: "つよい" }[difficulty] || "-";
}
function rankTableHtml(rows) {
var html = '<div style="overflow-x:auto"><table class="rank-table"><thead><tr>' +
"<th>順位</th><th>プレイヤー</th><th>KO</th><th>最大コンボ</th><th>速度(打/分)</th><th>正確率</th><th>難易度</th><th>日時</th>" +
"</tr></thead><tbody>";
rows.forEach(function (r) {
html += "<tr><td class='rank-num'>" + r.rank + "位</td><td>" + escapeHtml(r.name) + "</td>" +
"<td>" + r.ko + "</td><td>" + r.maxCombo + "</td><td>" + r.speed + "</td>" +
"<td>" + r.accuracy + "%</td><td>" + difficultyLabel(r.difficulty) + "</td><td>" + formatDate(r.date) + "</td></tr>";
});
return html + "</tbody></table></div>";
}
function renderLocalRanking(body) {
var rankings = T99.Storage.loadRankings();
if (!rankings.length) {
body.innerHTML = '<p class="empty-note">まだ記録がありません。CPU 99人バトルをプレイすると、' +
"順位・KO数・最大コンボ・速度・正確率がここに記録されます。</p>";
return;
}
body.innerHTML = rankTableHtml(rankings.slice(0, 20).map(function (r) {
return { rank: r.rank, name: r.name, ko: r.ko, maxCombo: r.maxCombo, speed: r.speed,
accuracy: r.accuracy, difficulty: r.difficulty, date: r.date };
})) +
'<button id="btn-clear-ranking" class="btn btn-small" type="button" style="margin-top:10px">記録を消去</button>';
$("btn-clear-ranking").addEventListener("click", function () {
if (global.confirm("ローカルランキングの記録をすべて消去しますか？")) {
T99.Storage.clearRankings();
showRanking("local");
}
});
}
function renderNationalRanking(body, mode) {
var label = mode === "cpu" ? "CPU戦" : "オンライン戦";
var registered = !!profile.onlinePlayerId;
body.innerHTML =
'<p class="empty-note" id="rank-online-status">' +
(T99.OnlineRanking.configured() ? "読み込み中…" : "オンラインサービス未接続") + "</p>" +
'<div style="margin:10px 0"><button id="btn-register-player" class="btn btn-small" type="button">' +
(registered ? "プレイヤー登録済み" : "プレイヤー登録") + "</button></div>" +
'<div id="rank-national-body"></div>';
$("btn-register-player").addEventListener("click", function () {
var btn = this;
btn.disabled = true;
T99.OnlineRanking.registerPlayer(profile.name).then(function (res) {
if (res.ok) {
profile.onlinePlayerId = res.player.id;
T99.Storage.saveProfile(profile);
$("rank-online-status").textContent = "プレイヤー登録が完了しました";
btn.textContent = "プレイヤー登録済み";
} else {
$("rank-online-status").textContent = res.reason;
btn.disabled = false;
}
});
});
if (!T99.OnlineRanking.configured()) return;
T99.OnlineRanking.fetchRankings(mode, 50).then(function (res) {
var target = $("rank-national-body");
if (!target) return;
if (!res.ok) { $("rank-online-status").textContent = res.reason; return; }
$("rank-online-status").textContent = label + " 全国ランキング（" + res.rows.length + "件）";
target.innerHTML = res.rows.length ? rankTableHtml(res.rows.map(function (r) {
return { rank: r.rank, name: r.player_name, ko: r.ko, maxCombo: r.max_combo,
speed: r.speed, accuracy: r.accuracy, difficulty: r.difficulty, date: r.played_at };
})) : '<p class="empty-note">まだ記録がありません。</p>';
});
}

function showSettings() {
openModal(
"<h2>設定</h2>" +
'<div class="setting-row"><label for="set-name">プレイヤーネーム</label>' +
'<input id="set-name" type="text" maxlength="12" value="' + escapeHtml(profile.name) + '"></div>' +
'<div class="setting-row"><label for="set-level">CPUの強さ</label>' +
'<select id="set-level">' +
'<option value="easy"' + (settings.cpuLevel === "easy"? " selected": "") + ">やさしい</option>" +
'<option value="normal"' + (settings.cpuLevel === "normal"? " selected": "") + ">ふつう</option>" +
'<option value="hard"' + (settings.cpuLevel === "hard"? " selected": "") + ">つよい</option>" +
"</select></div>" +
'<div class="setting-row"><label for="set-bgm-volume">BGM音量 <span id="bgm-volume-value">' + Math.round(settings.bgmVolume * 100) + '</span></label>' +
'<input id="set-bgm-volume" type="range" min="0" max="100" value="' + Math.round(settings.bgmVolume * 100) + '"></div>' +
'<div class="setting-row"><label for="set-se-volume">効果音量 <span id="se-volume-value">' + Math.round(settings.seVolume * 100) + '</span></label>' +
'<input id="set-se-volume" type="range" min="0" max="100" value="' + Math.round(settings.seVolume * 100) + '"></div>' +
'<div class="setting-row"><label for="set-muted">ミュート</label>' +
'<input id="set-muted" type="checkbox"' + (settings.muted? " checked": "") + "></div>" +
'<div class="setting-row"><label for="set-shake">ミス時の画面シェイク</label>' +
'<input id="set-shake" type="checkbox"' + (settings.shake? " checked": "") + "></div>" +
'<p class="empty-note" style="margin-top:14px">設定と名前はこのブラウザに保存され、次回起動時も維持されます。CPUの強さは次の試合から反映されます。</p>'
);
$("set-name").addEventListener("change", function () {
$("player-name").value = this.value.trim().slice(0, 12);
saveName();
});
$("set-level").addEventListener("change", function () {
settings.cpuLevel = this.value; T99.Storage.saveSettings(settings);
});
$("set-bgm-volume").addEventListener("input", function () {
settings.bgmVolume = Number(this.value) / 100;
$("bgm-volume-value").textContent = this.value;
applyAudioSettings(); T99.Storage.saveSettings(settings);
});
$("set-se-volume").addEventListener("input", function () {
settings.seVolume = Number(this.value) / 100;
$("se-volume-value").textContent = this.value;
applyAudioSettings(); T99.Storage.saveSettings(settings);
playSe("strategy");
});
$("set-muted").addEventListener("change", function () {
settings.muted = this.checked;
applyAudioSettings(); T99.Storage.saveSettings(settings);
});
$("set-shake").addEventListener("change", function () {
settings.shake = this.checked; T99.Storage.saveSettings(settings);
});
}

function escapeHtml(s) {
return String(s).replace(/[&<>"']/g, function (c) {
return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"}[c];
});
}

/* ================= 試合開始・終了 ================= */
function startMatch() {
unlockAudio();
saveName();
stopLoop();
countdownTimers.forEach(clearTimeout); countdownTimers = [];
strategy = "random"; targetMode = "auto"; manualTargetId = null; selecting = false; candidateId = null;
combo = 0; maxCombo = 0; correctKeys = 0; missKeys = 0; keyTimes = []; scoreTracker = makeScoreTracker();
session = null; resultSaved = false; lastResult = null; promptDeck = makePromptDeck();

engine = new T99.CpuMatch({
playerName: profile.name,
cpuLevel: settings.cpuLevel,
onEvent: onEngineEvent
});
buildPanels();
$("battle-log").innerHTML = "";
$("player-name-display").textContent = profile.name;
showScreen("game");
T99.Audio.setScene("early");
updateStrategyUI();
updateAll();

/* カウントダウン */
var cd = $("countdown");
cd.classList.remove("hidden");
["3", "2", "1", "GO!"].forEach(function (label, i) {
countdownTimers.push(setTimeout(function () {
cd.textContent = label;
playSe("count", { go: label === "GO!" });
if (label === "GO!") {
countdownTimers.push(setTimeout(function () { cd.classList.add("hidden");}, 450));
engine.start();
engine.setPlayerTarget(strategy, targetMode === "manual" ? manualTargetId : null, true);
nextPrompt();
log("試合開始！ 最後の1人を目指せ！");
updateAll();
}
}, i * 600));
});
$("prompt-text").textContent = "まもなく開始…";
$("prompt-kana").textContent = "";
$("prompt-romaji").innerHTML = "";
startLoop();
}

function quitToTitle() {
stopLoop();
countdownTimers.forEach(clearTimeout); countdownTimers = [];
engine = null;
profile = T99.Storage.loadProfile();
$("player-name").value = profile.name;
renderProfile();
showScreen("title");
T99.Audio.setScene("title");
}

function endMatch() {
if (resultSaved ||!engine) return;
resultSaved = true;
var player = engine.player();
var minutes = Math.max(engine.elapsed, 1) / 60;
var speed = Math.round(correctKeys / minutes);
var total = correctKeys + missKeys;
var accuracy = total? Math.round(correctKeys / total * 1000) / 10: 100;
lastResult = {
name: profile.name,
rank: player.rank || engine.aliveCount,
ko: player.ko,
maxCombo: maxCombo,
speed: speed,
accuracy: accuracy,
timeSec: Math.round(engine.elapsed),
difficulty: settings.cpuLevel,
score: scoreTracker.score,
date: new Date().toISOString()
};
var prevBestScore = T99.Storage.loadBestScores().cpu || 0;
var recorded = T99.Storage.recordResult(lastResult);
if (T99.OnlineRanking.configured() && profile.onlinePlayerId) {
T99.OnlineRanking.submitCpuResult(profile.onlinePlayerId, lastResult);
}
profile = recorded.profile;

var win = lastResult.rank === 1;
var title = $("result-title");
title.textContent = win? "優勝！": "試合終了";
title.classList.toggle("win", win);
$("result-rank-num").textContent = lastResult.rank;
$("result-message").textContent = win
? "99人の頂点に立った！見事なタイピングだった！"
: lastResult.rank <= 10? "あと少しで優勝だった…！次こそ頂点へ。"
: lastResult.rank <= 30? "上位に食い込んだ。戦略の切り替えでさらに上を目指そう。"
: "序盤の集中攻撃に注意。カウンターととどめ狙いを使い分けよう。";
$("result-ko").textContent = lastResult.ko;
$("result-combo").textContent = lastResult.maxCombo;
$("result-speed").textContent = lastResult.speed + " 打/分";
$("result-accuracy").textContent = lastResult.accuracy + "%";
$("result-time").textContent = formatTime(lastResult.timeSec);
$("result-score").textContent = lastResult.score + " 点";
var bestScore = Math.max(prevBestScore, lastResult.score);
var scoreDiff = lastResult.score - prevBestScore;
$("result-best-score").textContent = bestScore + " 点";
$("result-new-record").classList.toggle("hidden", scoreDiff <= 0);
$("result-score-diff").textContent =
scoreDiff > 0 ? "自己ベスト更新！ +" + scoreDiff + " 点" :
scoreDiff === 0 ? "自己ベストと同点" : "自己ベストまであと " + (-scoreDiff) + " 点";
T99.Audio.setScene(win ? "win" : "lose");
playSe(win ? "win" : "lose");
setTimeout(function () { stopLoop(); showScreen("result");}, win? 900: 1200);
}

function formatTime(sec) {
sec = Math.floor(sec);
return Math.floor(sec / 60) + ":" + (sec % 60 < 10? "0": "") + (sec % 60);
}

/* X共有文（投稿画面を開くだけで自動投稿はしない） */
function buildShareText(result) {
return "\u3010TYPING 99\u301199人対戦タイピングで " + result.rank + "位！\n" +
"KO数：" + result.ko + " / 最大コンボ：" + result.maxCombo +
" / タイピング速度：" + result.speed + "打/分\n#TYPING99";
}
T99.buildShareText = buildShareText;

/* ================= エンジンイベント ================= */
function onEngineEvent(ev) {
if (!engine) return;
if (ev.type === "damage") {
flashCard(ev.targetId);
if (ev.targetId === 0) { playSe("hurt"); }
} else if (ev.type === "ko") {
var killer = ev.killerId!== null? engine.participants[ev.killerId]: null;
var victim = engine.participants[ev.victimId];
if (ev.killerId === 0) {
scoreTracker.ko();
log("💥 " + victim.name + " をKO！（" + victim.rank + "位）HP+5回復", "log-ko");
playSe("ko");
} else if (ev.victimId === 0) {
log("💀 " + (killer? killer.name: "???") + " に倒された…（" + victim.rank + "位）", "log-danger");
} else if (victim.rank <= 20 || ev.aliveCount % 10 === 0) {
log(victim.name + " が脱落（" + victim.rank + "位）／ 残り" + ev.aliveCount + "人");
}
updatePanels();
syncTargetModeAfterKo(ev.victimId);
updateBattleBgm();
} else if (ev.type === "paceup") {
var warn = $("pace-warning");
warn.textContent = "⚠ PACE UP! " + T99.PHASE_NAMES[ev.phase] + "：問題が長くなり、CPUが速くなる！";
warn.classList.remove("hidden");
playSe("paceup");
updateBattleBgm();
log("⚠ ペースアップ！ " + T99.PHASE_NAMES[ev.phase] + "に突入", "log-danger");
setTimeout(function () { warn.classList.add("hidden");}, 2600);
} else if (ev.type === "finish") {
endMatch();
}
}

function log(message, cls) {
var box = $("battle-log");
var line = document.createElement("div");
if (cls) line.className = cls;
line.textContent = message;
box.appendChild(line);
while (box.children.length > 3) box.removeChild(box.firstChild);
}

/* ================= お題・入力 ================= */
function nextPrompt() {
if (!engine || engine.finished) return;
/* 未出題の問題からフェーズ別出題率で選ぶ（1試合中の重複なし） */
var prompt = promptDeck.next(engine.phase);
session = new T99.TypingSession(prompt);
promptStartedAt = performance.now();
var len = session.guideLength();
promptTimeLimit = Math.min(26, Math.max(3.5, len * (0.62 - engine.phase * 0.05)));
renderPrompt();
}

function renderPrompt() {
if (!session) return;
/* 問題の長さに応じて表示クラスを切り替え、文字サイズを自動調整する */
var guideLen = session.guideLength();
var lenClass = guideLen > 55 ? " len-xlong"
: guideLen > 30 ? " len-long"
: guideLen > 14 ? " len-medium" : "";
$("prompt-box").className = "prompt-box" + lenClass;
$("prompt-text").innerHTML = promptHtml(session.prompt.text);
$("prompt-kana").textContent = session.prompt.kana;
var d = session.display();
$("prompt-romaji").innerHTML =
'<span class="typed">' + escapeHtml(d.typed) + "</span>" +
'<span class="current">' + escapeHtml(d.current) + "</span>" +
'<span class="rest">' + escapeHtml(d.rest) + "</span>";
}

function recentCps() {
var now = performance.now();
keyTimes = keyTimes.filter(function (t) { return now - t < 8000;});
if (keyTimes.length < 4) return 2.5;
var span = Math.max((now - keyTimes[0]) / 1000, 1);
return Math.min(7, Math.max(0.8, keyTimes.length / span));
}

/* 攻撃力：お題の長さ × 入力速度 × コンボ × フェーズ（長文ボーナス） */
function calcDamage(guideLen, typingSec) {
var cps = guideLen / Math.max(typingSec, 0.4);
var speedFactor = Math.min(1.7, 0.7 + cps * 0.18);
var longBonus = guideLen >= 20? 4: guideLen >= 14? 2: 0;
var damage = (5 + Math.min(guideLen, 28) * 0.7) * speedFactor
+ Math.min(combo, 30) * 0.15
+ (engine? engine.phase * 1.2: 0) + longBonus;
return Math.round(damage * 10) / 10;
}

function onCorrectPrompt() {
scoreTracker.promptComplete();
combo += 1;
scoreTracker.comboReached(combo);
maxCombo = Math.max(maxCombo, combo);
var player = engine.player();
player.combo = combo;
player.maxCombo = maxCombo;
engine.setPlayerAccuracy(correctKeys / Math.max(1, correctKeys + missKeys), combo);
var typingSec = (performance.now() - promptStartedAt) / 1000;
var damage = calcDamage(session.guideLength(), typingSec);
var result = engine.playerAttack(damage);
if (result) {
var target = engine.participants[result.targetId];
log("⚔ " + target.name + " に " + result.damage + " ダメージ！（" + combo + "コンボ）");
playSe("attack");
}
if (/ん$/.test(session.prompt.kana)) swallowNUntil = performance.now() + 300;
if (!engine.finished) nextPrompt();
updateAll();
}

function onMiss() {
missKeys += 1;
combo = 0;
if (engine) {
engine.player().combo = 0;
engine.setPlayerAccuracy(correctKeys / Math.max(1, correctKeys + missKeys), 0);
}
playSe("miss");
var flash = $("miss-flash");
flash.classList.remove("hidden");
setTimeout(function () { flash.classList.add("hidden");}, 350);
if (settings.shake) {
var box = $("prompt-box");
box.classList.remove("shake");
void box.offsetWidth;
box.classList.add("shake");
}
}

/* 問題スキップ：HP5消費・コンボリセット・攻撃なし。
   スキップした問題は出題済みとして記録済みのため再出題されない。
   次の問題へ即移行するので時間切れペナルティは二重に適用されない。 */
var lastSkipAt = 0;
function skipPrompt() {
if (!engine || !engine.running || engine.finished || !session) return false;
var player = engine.player();
if (!player.alive || player.hp <= 5) return false;
/* 1回の操作でスキップ処理が重複しないようにする
   （Spaceキーとボタン有効化が同時に発火した場合など） */
var now = performance.now();
if (now - lastSkipAt < 250) return false;
lastSkipAt = now;
player.hp = Math.max(0, Math.round((player.hp - 5) * 10) / 10);
combo = 0;
player.combo = 0;
engine.setPlayerAccuracy(correctKeys / Math.max(1, correctKeys + missKeys), 0);
log("⏭ 問題をスキップ（HP-5）");
playSe("strategy");
/* 現在の問題の入力状態を破棄してから次の未出題問題へ移行する。
   nextPrompt() で制限時間タイマーも張り替わるため、
   古い問題の時間切れペナルティは適用されない。 */
session = null;
swallowNUntil = 0;
nextPrompt();
updateAll();
return true;
}

function onPromptTimeout() {
if (!engine || engine.finished ||!engine.player().alive) return;
onMiss();
var player = engine.player();
player.hp = Math.max(0, player.hp - 3);
log("⏰ 時間切れ！ HP-3", "log-danger");
if (player.hp <= 0) {
var killer = player.lastAttackerId!== null? engine.participants[player.lastAttackerId]: null;
engine.eliminate(killer, player);
return;
}
nextPrompt();
updateAll();
}

function handleTypingKey(ch) {
if (!engine ||!engine.running || engine.finished ||!session) return;
if (ch === "n" && performance.now() < swallowNUntil && session.typed === "") {
swallowNUntil = 0;
return; /* 語末「ん」の nn 入力の2打目 */
}
if (session.input(ch)) {
correctKeys += 1;
scoreTracker.correctKey();
keyTimes.push(performance.now());
playSe("key", { combo: combo });
if (session.done) onCorrectPrompt();
else renderPrompt();
} else {
onMiss();
}
updatePlayerStatus();
}

/* ================= 戦略・ターゲット ================= */
var strategyToastTimer = null;
function showStrategyToast(text) {
var toast = $("strategy-toast");
if (!toast) return;
toast.textContent = text;
toast.classList.remove("hidden", "show");
void toast.offsetWidth; /* アニメーションを最初から再生する */
toast.classList.add("show");
clearTimeout(strategyToastTimer);
strategyToastTimer = setTimeout(function () {
toast.classList.add("hidden");
toast.classList.remove("show");
}, 800); /* 0.8秒後に自動消去。連続切り替え時はタイマーを張り替えて最新だけ表示 */
}

function setTargetMode(mode) {
targetMode = mode;
selecting = mode === "selecting";
if (mode === "auto") { manualTargetId = null; candidateId = null; }
if (mode === "manual") { candidateId = null; }
}

/* 自動モードへ戻る：手動固定を完全に解除し、戦略に従って対象を選び直す */
function returnToAuto(toastText) {
setTargetMode("auto");
if (engine) engine.setPlayerTarget(strategy, null, true);
if (toastText) showStrategyToast(toastText);
updateStrategyUI();
updateAll();
}

function setStrategy(next) {
strategy = next;
playSe("strategy");
returnToAuto("戦略変更：" + STRATEGY_NAMES[strategy]);
}

function aliveCpuIds() {
if (!engine) return [];
return engine.participants.filter(function (p) { return p.alive && !p.isPlayer; })
.map(function (p) { return p.id; });
}

function enterSelecting() {
var ids = aliveCpuIds();
if (!ids.length) return;
var current = engine.player().currentTargetId;
candidateId = (current !== null && ids.indexOf(current) !== -1) ? current : ids[0];
manualTargetId = null;
setTargetMode("selecting");
updateStrategyUI();
updateAll();
}

function moveCandidate(dir) {
var ids = aliveCpuIds();
if (!ids.length) return;
var idx = ids.indexOf(candidateId);
idx = (idx + dir + ids.length) % ids.length;
candidateId = ids[idx];
updateAll();
}

function confirmCandidate() {
if (targetMode !== "selecting" || candidateId === null) return;
manualTargetId = candidateId;
setTargetMode("manual");
if (engine) engine.setPlayerTarget(strategy, manualTargetId);
showStrategyToast("🎯 " + engine.participants[manualTargetId].name + " を狙う");
playSe("strategy");
updateStrategyUI();
updateAll();
}

function cancelManual() {
returnToAuto("自動戦略：" + STRATEGY_NAMES[strategy]);
}

/* 手動ターゲット／選択候補が脱落したら、表示と内部状態を自動モードへ同期する */
function syncTargetModeAfterKo(victimId) {
if (targetMode === "manual" && victimId === manualTargetId) {
returnToAuto("自動戦略：" + STRATEGY_NAMES[strategy]);
} else if (targetMode === "selecting" && victimId === candidateId) {
var ids = aliveCpuIds();
candidateId = ids.length ? ids[0] : null;
if (candidateId === null) returnToAuto(null);
else updateAll();
}
}

function updateStrategyUI() {
document.querySelectorAll(".chip").forEach(function (chip) {
chip.classList.toggle("active",
chip.dataset.strategy === strategy && targetMode === "auto");
});
$("strategy-mode").textContent = targetMode === "selecting"
? "手動選択中（矢印キーで変更 / Enter確定 / Escで自動へ）"
: targetMode === "manual" ? "手動ターゲット中（Esc／戦略ボタンで自動戦略へ）"
: "自動：" + STRATEGY_NAMES[strategy];
}

/* ================= 描画 ================= */
function buildPanels() {
[["panel-left", 1, 49], ["panel-right", 50, 98]].forEach(function (cfg) {
var panel = $(cfg[0]);
panel.innerHTML = "";
for (var id = cfg[1]; id <= cfg[2]; id++) {
var p = engine.participants[id];
var card = document.createElement("div");
card.className = "cpu-card";
card.id = "cpu-card-" + id;
card.title = p.name;
card.innerHTML =
'<div class="cpu-name">' + escapeHtml(p.name) + "</div>" +
'<div class="cpu-hp"><div class="cpu-hp-fill" style="width:100%"></div></div>' +
'<div class="cpu-meta"><span class="cpu-ko">KO 0</span><span class="cpu-hp-num">120</span></div>';
(function (cpuId) {
card.addEventListener("click", function () {
if (!engine || engine.finished) return;
var target = engine.participants[cpuId];
if (!target.alive) return;
candidateId = cpuId;
manualTargetId = null;
setTargetMode("selecting");
confirmCandidate();
});
})(id);
panel.appendChild(card);
}
});
}

function flashCard(id) {
if (id === 0) return;
var card = $("cpu-card-" + id);
if (!card) return;
var now = performance.now();
if (card.dataset.flashAt && now - Number(card.dataset.flashAt) < 250) return;
card.dataset.flashAt = now;
card.classList.add("hit");
setTimeout(function () { card.classList.remove("hit");}, 300);
}

function updatePanels() {
if (!engine) return;
var playerTarget = engine.player().currentTargetId;
for (var id = 1; id <= 98; id++) {
var p = engine.participants[id];
var card = $("cpu-card-" + id);
if (!card) continue;
var pct = Math.max(0, p.hp / p.maxHp * 100);
card.querySelector(".cpu-hp-fill").style.width = pct + "%";
card.classList.toggle("dead",!p.alive);
card.classList.toggle("hp-mid", p.alive && pct <= 55 && pct > 28);
card.classList.toggle("hp-low", p.alive && pct <= 28);
card.classList.toggle("targeted", p.alive && id === playerTarget &&!selecting);
card.classList.toggle("candidate", selecting && id === candidateId);
card.classList.toggle("attacking-me", p.alive && p.currentTargetId === 0);
var meta = p.alive? "KO " + p.ko: p.rank + "位";
var koEl = card.querySelector(".cpu-ko");
if (koEl.textContent!== meta) koEl.textContent = meta;
var hpText = p.alive? String(Math.ceil(p.hp)): "脱落";
var hpEl = card.querySelector(".cpu-hp-num");
if (hpEl.textContent!== hpText) hpEl.textContent = hpText;
}
}

function updatePlayerStatus() {
if (!engine) return;
var player = engine.player();
var pct = Math.max(0, player.hp / player.maxHp * 100);
$("player-hp-bar").style.width = pct + "%";
document.querySelector(".bar-hp").classList.toggle("low", pct <= 28);
$("player-hp-text").textContent = Math.ceil(player.hp) + " / " + player.maxHp;
$("combo").textContent = combo;
if ($("hud-score")) $("hud-score").textContent = scoreTracker.score;
var skipBtn = $("btn-skip");
if (skipBtn) skipBtn.disabled = !engine.running || engine.finished || player.hp <= 5;
var minutes = Math.max(engine.elapsed, 1) / 60;
$("stat-speed").textContent = Math.round(correctKeys / minutes);
var total = correctKeys + missKeys;
$("stat-accuracy").textContent = total? Math.round(correctKeys / total * 1000) / 10: 100;
if (session && engine.running) {
var len = session.guideLength();
var estSec = len / recentCps();
$("attack-power").textContent = calcDamage(len, estSec);
} else {
$("attack-power").textContent = "-";
}
}

function updateTargetCard() {
if (!engine) return;
var focusId = selecting? candidateId: engine.player().currentTargetId;
var target = focusId!== null && focusId!== undefined? engine.participants[focusId]: null;
if (!target) {
$("target-name").textContent = "---";
$("target-hp-text").textContent = "";
$("target-hp-bar").style.width = "0%";
$("target-info").innerHTML = "";
} else {
$("target-name").textContent = (selecting? "選択中：": "") + target.name;
$("target-hp-text").textContent = "HP " + Math.ceil(target.hp) + " / " + target.maxHp;
$("target-hp-bar").style.width = Math.max(0, target.hp / target.maxHp * 100) + "%";
$("target-info").innerHTML =
"ターゲット情報：<b>" + escapeHtml(target.name) + "</b>" +
"　KO <b>" + target.ko + "</b>" +
"　入力速度 約<b>" + Math.round(target.speed * 60) + "打/分</b>" +
"　正確率 約<b>" + Math.round(target.accuracy * 100) + "%</b>" +
"　戦略 <b>" + STRATEGY_NAMES[target.strategy] + "</b>";
}
var attackers = engine.attackersTargeting(0);
var warn = $("incoming-warning");
if (attackers >= 2 && engine.player().alive) {
warn.textContent = "⚠ " + attackers + "人から集中攻撃を受けている！";
warn.classList.remove("hidden");
} else {
warn.classList.add("hidden");
}
}

function updateHud() {
if (!engine) return;
var player = engine.player();
$("hud-alive").textContent = engine.aliveCount;
$("hud-time").textContent = formatTime(engine.elapsed);
$("hud-ko").textContent = player.ko;
$("hud-rank").textContent = player.alive? engine.aliveCount: player.rank;
$("hud-phase").textContent = T99.PHASE_NAMES[engine.phase];
}

function updateAll() {
updateHud();
updatePanels();
updatePlayerStatus();
updateTargetCard();
}

/* ================= メインループ ================= */
function startLoop() {
stopLoop();
lastFrameAt = performance.now();
var frame = function (now) {
rafId = requestAnimationFrame(frame);
var dt = Math.min(0.05, (now - lastFrameAt) / 1000);
lastFrameAt = now;
if (!engine || screen!== "game") return;
if (engine.running &&!engine.finished) {
engine.player().speed = recentCps(); /* 強者狙いの判定に実測速度を使う */
engine.tick(dt);
/* お題の制限時間 */
if (session &&!engine.finished) {
var remain = promptTimeLimit - (now - promptStartedAt) / 1000;
var bar = $("time-bar");
bar.style.width = Math.max(0, remain / promptTimeLimit * 100) + "%";
bar.parentElement.classList.toggle("danger", remain < promptTimeLimit * 0.3);
if (remain <= 0) onPromptTimeout();
}
}
if (now - lastPanelAt > 120) {
lastPanelAt = now;
updateAll();
}
};
rafId = requestAnimationFrame(frame);
}
function stopLoop() {
if (rafId!== null) cancelAnimationFrame(rafId);
rafId = null;
}

/* ================= キーボード ================= */
/* Spaceキーはタイピング入力処理より優先して検知する。
   入力途中でも確実にスキップでき、画面スクロールも防ぐ。
   e.keyだけでなくe.codeでも判定し、フォーカス中のボタン有効化と競合させない。 */
document.addEventListener("keydown", function (e) {
if (screen !== "game" || modalOpen()) return;
if (e.ctrlKey || e.metaKey || e.altKey) return;
if (e.code === "Space" || e.key === " " || e.key === "Spacebar") {
e.preventDefault();
e.stopPropagation();
if (!e.repeat) skipPrompt();
}
}, true);

document.addEventListener("keydown", function (e) {
if (modalOpen()) {
if (e.key === "Escape") closeModal();
return;
}
if (screen!== "game") return;
if (e.ctrlKey || e.metaKey || e.altKey) return;

var key = e.key;
if (key === "Tab") {
e.preventDefault();
if (targetMode !== "selecting") enterSelecting();
else moveCandidate(e.shiftKey? -1: 1);
return;
}
if (key.indexOf("Arrow") === 0) {
e.preventDefault(); /* ページスクロール等のブラウザ標準操作を防ぐ */
if (e.repeat) return;
if (targetMode === "selecting") {
moveCandidate((key === "ArrowRight" || key === "ArrowDown")? 1: -1);
} else {
var map = { ArrowLeft: "random", ArrowUp: "counter", ArrowDown: "finisher", ArrowRight: "strong"};
setStrategy(map[key]);
}
return;
}
if (key === "Enter") {
e.preventDefault();
if (targetMode === "selecting") confirmCandidate();
return;
}
if (key === "Escape") {
e.preventDefault();
if (targetMode !== "auto") cancelManual();
return;
}
if (key === "Backspace") { e.preventDefault(); return;}
if (key.length === 1 && /[a-zA-Z-]/.test(key) &&!e.repeat) {
handleTypingKey(key.toLowerCase());
}
});

/* ================= 初期化 ================= */
function init() {
if (settings.sound === false && settings.muted === false &&
    settings.bgmVolume === 0.7 && settings.seVolume === 0.8) {
settings.muted = true; /* 旧「効果音OFF」設定を引き継ぐ */
}
applyAudioSettings();
T99.Audio.setScene("title");
document.addEventListener("pointerdown", unlockAudio);
document.addEventListener("keydown", unlockAudio);
$("player-name").value = profile.name;
renderProfile();
$("btn-save-name").addEventListener("click", function () {
saveName();
$("btn-save-name").textContent = "保存しました";
setTimeout(function () { $("btn-save-name").textContent = "保存";}, 1400);
});
$("player-name").addEventListener("keydown", function (e) {
if (e.key === "Enter") { e.preventDefault(); startMatch();}
});
$("btn-start-cpu").addEventListener("click", startMatch);
$("btn-online").addEventListener("click", showOnline);
$("btn-online-1v1").addEventListener("click", showOnline1v1);
$("btn-room-create").addEventListener("click", showRoomCreate);
$("btn-room-join").addEventListener("click", function () { showRoomJoin(""); });
$("btn-ranking").addEventListener("click", showRanking);
$("btn-settings").addEventListener("click", showSettings);
$("btn-skip").addEventListener("click", function () { skipPrompt(); this.blur(); });
$("btn-quit").addEventListener("click", quitToTitle);
$("btn-retry").addEventListener("click", startMatch);
$("btn-result-title").addEventListener("click", quitToTitle);
$("btn-result-ranking").addEventListener("click", showRanking);
$("btn-share-x").addEventListener("click", function () {
if (!lastResult) return;
var url = "https://x.com/intent/post?text=" + encodeURIComponent(buildShareText(lastResult));
global.open(url, "_blank", "noopener");
});
$("modal-close").addEventListener("click", closeModal);
$("modal-overlay").addEventListener("click", function (e) {
if (e.target === this) closeModal();
});
document.querySelectorAll(".chip").forEach(function (chip) {
chip.addEventListener("click", function () { setStrategy(chip.dataset.strategy); chip.blur(); });
});
showScreen("title");
var roomParam = new URLSearchParams(location.search).get("room");
if (roomParam) {
if (/^[A-Za-z0-9]{6}$/.test(roomParam)) showRoomJoin(roomParam.toUpperCase());
else { showRoomJoin(""); var _e=$("cr-join-status"); if(_e) _e.textContent="招待リンクのルームIDが無効です"; }
}
}

/* 動作確認用フック（コンソールから状態を参照できる） */
global.__T99 = {
getEngine: function () { return engine;},
getSession: function () { return session;},
getState: function () {
return {
screen: screen, strategy: strategy, targetMode: targetMode, manualTargetId: manualTargetId,
selecting: selecting, candidateId: candidateId,
combo: combo, maxCombo: maxCombo,
correctKeys: correctKeys, missKeys: missKeys, lastResult: lastResult, score: scoreTracker.score
};
},
getPromptDeck: function () { return promptDeck;},
getOnlineLobby: function () { return onlineLobby;},
updateBattleBgm: updateBattleBgm,
showPrompt: function (prompt) {
session = new T99.TypingSession(prompt);
promptStartedAt = performance.now();
promptTimeLimit = 60;
renderPrompt();
},
nextPrompt: nextPrompt,
startMatch: startMatch
};

if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
else init();
})(typeof window!== "undefined"? window: globalThis);
