/* TYPING 99 - 全国ランキング / プレイヤー登録（Supabase REST API）
   第1段階: プレイヤー登録と、CPU戦・オンライン戦を分けた全国ランキング。
   - 設定（online-config.js）が未入力の間は接続せず、
     「オンラインサービス未接続」を返す。架空の順位は表示しない。
   - ブラウザには anon key のみ置き、秘密鍵は埋め込まない。
   - スコアは無条件に信用しない: 送信前に範囲検証し、DB側でも
     CHECK 制約と RLS で検証する（supabase/schema.sql）。
     オンライン対戦の戦績はクライアントから登録できず、
     将来サーバー（Cloudflare Workers）側でのみ登録する。 */
(function (global) {
  "use strict";
  var T99 = global.T99 = global.T99 || {};

  function config() { return T99.ONLINE_CONFIG || {}; }
  function configured() {
    var c = config();
    return !!(c.supabaseUrl && c.supabaseAnonKey);
  }
  var SESSION_KEY = "typing99.onlineSession.v1";
  function loadSession() {
    try { return JSON.parse(global.localStorage.getItem(SESSION_KEY)); }
    catch (e) { return null; }
  }
  function saveSession(session) {
    try { global.localStorage.setItem(SESSION_KEY, JSON.stringify(session)); }
    catch (e) {}
  }
  function headers(withAuth) {
    var c = config();
    var h = {
      /* publishable key は JWT ではないため apikey ヘッダーのみで送る
         （Authorization: Bearer に入れると Invalid JWT になる） */
      "apikey": c.supabaseAnonKey,
      "Content-Type": "application/json"
    };
    /* 認証ユーザーのアクセストークン（JWT）は Bearer で送る。
       RLS の auth.uid() はこのトークンから判定される。 */
    var session = withAuth ? loadSession() : null;
    if (session && session.accessToken) {
      h["Authorization"] = "Bearer " + session.accessToken;
    }
    return h;
  }
  /* Supabase Auth 匿名サインインで認証ユーザーを作り、セッションを保存する */
  function signInAnonymously() {
    var existing = loadSession();
    if (existing && existing.userId && existing.accessToken) {
      return Promise.resolve({ ok: true, session: existing });
    }
    return global.fetch(config().supabaseUrl + "/auth/v1/signup", {
      method: "POST",
      headers: headers(false),
      body: JSON.stringify({})
    }).then(function (res) {
      if (!res.ok) throw new Error("auth failed: " + res.status);
      return res.json();
    }).then(function (data) {
      if (!data.access_token || !data.user || !data.user.id) {
        throw new Error("auth response invalid");
      }
      var session = { userId: data.user.id, accessToken: data.access_token };
      saveSession(session);
      return { ok: true, session: session };
    }).catch(function () {
      return { ok: false, reason: "オンラインサービス未接続" };
    });
  }
  function notConnected() {
    return Promise.resolve({ ok: false, reason: "オンラインサービス未接続" });
  }

  /* 戦績の妥当性検証（異常値・不正な送信を弾く。DB側でも同じ範囲を強制） */
  function validateResult(r) {
    if (!r || typeof r !== "object") return "結果データがありません";
    if (!(r.rank >= 1 && r.rank <= 99)) return "順位が範囲外です";
    if (!(r.ko >= 0 && r.ko <= 98)) return "KO数が範囲外です";
    if (!(r.maxCombo >= 0 && r.maxCombo <= 10000)) return "最大コンボが範囲外です";
    if (!(r.speed >= 0 && r.speed <= 1200)) return "タイピング速度が範囲外です";
    if (!(r.accuracy >= 0 && r.accuracy <= 100)) return "正確率が範囲外です";
    if (["easy", "normal", "hard"].indexOf(r.difficulty) === -1) return "難易度が不正です";
    return null;
  }

  /* プレイヤー登録: 匿名サインインで認証し、players.id = 認証ユーザーID で登録。
     他人のIDでの登録は RLS（id = auth.uid()）で防止される。 */
  function registerPlayer(name) {
    if (!configured()) return notConnected();
    var trimmed = String(name || "").trim().slice(0, 12);
    if (!trimmed) return Promise.resolve({ ok: false, reason: "プレイヤー名が未入力です" });
    return signInAnonymously().then(function (auth) {
      if (!auth.ok) return auth;
      return global.fetch(config().supabaseUrl + "/rest/v1/players", {
        method: "POST",
        headers: Object.assign(headers(true),
          { "Prefer": "return=representation,resolution=merge-duplicates" }),
        body: JSON.stringify({ id: auth.session.userId, name: trimmed })
      }).then(function (res) {
        if (!res.ok) throw new Error("register failed: " + res.status);
        return res.json();
      }).then(function (rows) {
        return { ok: true, player: rows[0] };
      }).catch(function () {
        return { ok: false, reason: "オンラインサービス未接続" };
      });
    });
  }

  /* 全国ランキング取得: mode は "cpu" / "online"（別々に管理） */
  function fetchRankings(mode, limit) {
    if (!configured()) return notConnected();
    var url = config().supabaseUrl + "/rest/v1/results" +
      "?mode=eq." + encodeURIComponent(mode) +
      "&select=player_name,rank,ko,max_combo,speed,accuracy,difficulty,played_at" +
      "&order=rank.asc,ko.desc,speed.desc&limit=" + (limit || 50);
    return global.fetch(url, { headers: headers() })
      .then(function (res) {
        if (!res.ok) throw new Error("fetch failed: " + res.status);
        return res.json();
      })
      .then(function (rows) { return { ok: true, rows: rows }; })
      .catch(function () { return { ok: false, reason: "オンラインサービス未接続" }; });
  }

  /* CPU戦の戦績を全国ランキングへ登録（検証済みの範囲のみ）。
     オンライン戦の戦績はここからは登録できない（サーバー側で登録する）。 */
  function submitCpuResult(playerId, result) {
    if (!configured()) return notConnected();
    var error = validateResult(result);
    if (error) return Promise.resolve({ ok: false, reason: error });
    if (!playerId) return Promise.resolve({ ok: false, reason: "プレイヤー未登録です" });
    var session = loadSession();
    if (!session || session.userId !== playerId) {
      /* 他人のIDでの登録はクライアントでも止める（最終的には RLS が防止） */
      return Promise.resolve({ ok: false, reason: "プレイヤー認証が必要です" });
    }
    return global.fetch(config().supabaseUrl + "/rest/v1/results", {
      method: "POST",
      headers: Object.assign(headers(true), { "Prefer": "return=minimal" }),
      body: JSON.stringify({
        player_id: playerId,
        player_name: String(result.name || "").slice(0, 12),
        mode: "cpu",
        rank: result.rank,
        ko: result.ko,
        max_combo: result.maxCombo,
        speed: result.speed,
        accuracy: result.accuracy,
        difficulty: result.difficulty,
        verified: false /* CPU戦は自己申告のため未検証として記録 */
      })
    }).then(function (res) {
      if (!res.ok) throw new Error("submit failed: " + res.status);
      return { ok: true };
    }).catch(function () {
      return { ok: false, reason: "オンラインサービス未接続" };
    });
  }

  T99.OnlineRanking = {
    configured: configured,
    registerPlayer: registerPlayer,
    fetchRankings: fetchRankings,
    submitCpuResult: submitCpuResult,
    validateResult: validateResult
  };
})(typeof window !== "undefined" ? window : globalThis);
