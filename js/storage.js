/* TYPING 99 - localStorage 保存（プロフィール / ランキング / 設定） */
(function (global) {
  "use strict";
  var T99 = global.T99 = global.T99 || {};

  var KEYS = {
    profile: "typing99.profile.v1",
    rankings: "typing99.rankings.v1",
    settings: "typing99.settings.v1"
  };

  function load(key, fallback) {
    try {
      var raw = global.localStorage.getItem(key);
      if (!raw) return fallback;
      var parsed = JSON.parse(raw);
      return parsed && typeof parsed === "object" ? parsed : fallback;
    } catch (e) { return fallback; }
  }
  function save(key, value) {
    try { global.localStorage.setItem(key, JSON.stringify(value)); return true; }
    catch (e) { return false; }
  }

  var DEFAULT_PROFILE = {
    name: "", games: 0, wins: 0, bestRank: null, totalKo: 0,
    bestCombo: 0, bestSpeed: 0, bestAccuracy: 0, onlinePlayerId: null,
    bestScores: { cpu: 0, online1v1: 0, custom: 0 }
  };
  var DEFAULT_SETTINGS = { cpuLevel: "normal", sound: true, shake: true, bgmVolume: 0.7, seVolume: 0.8, muted: false };

  T99.Storage = {
    loadProfile: function () {
      var p = load(KEYS.profile, {});
      var out = {};
      for (var k in DEFAULT_PROFILE) out[k] = (k in p) ? p[k] : DEFAULT_PROFILE[k];
      return out;
    },
    saveProfile: function (profile) { return save(KEYS.profile, profile); },

    loadSettings: function () {
      var s = load(KEYS.settings, {});
      var out = {};
      for (var k in DEFAULT_SETTINGS) out[k] = (k in s) ? s[k] : DEFAULT_SETTINGS[k];
      return out;
    },
    saveSettings: function (settings) { return save(KEYS.settings, settings); },

    loadRankings: function () {
      var list = load(KEYS.rankings, []);
      return Array.isArray(list) ? list : [];
    },
    /* 試合結果をローカルランキングへ記録し、自己ベストも更新する */
    /* モード別自己ベストスコア（cpu / online1v1 / custom） */
    recordBestScore: function (mode, score) {
      var profile = this.loadProfile();
      if (!profile.bestScores) profile.bestScores = { cpu: 0, online1v1: 0, custom: 0 };
      var prev = profile.bestScores[mode] || 0;
      if (score > prev) profile.bestScores[mode] = score;
      this.saveProfile(profile);
      return { best: profile.bestScores[mode], prevBest: prev, isNewBest: score > prev };
    },
    loadBestScores: function () {
      var profile = this.loadProfile();
      return profile.bestScores || { cpu: 0, online1v1: 0, custom: 0 };
    },

    recordResult: function (result) {
      var rankings = this.loadRankings();
      rankings.push(result);
      rankings.sort(function (a, b) {
        return (a.rank - b.rank) || (b.ko - a.ko) || (b.speed - a.speed) || (b.maxCombo - a.maxCombo);
      });
      rankings = rankings.slice(0, 50);
      save(KEYS.rankings, rankings);

      var profile = this.loadProfile();
      profile.name = result.name;
      profile.games += 1;
      if (result.rank === 1) profile.wins += 1;
      if (profile.bestRank === null || result.rank < profile.bestRank) profile.bestRank = result.rank;
      profile.totalKo += result.ko;
      profile.bestCombo = Math.max(profile.bestCombo, result.maxCombo);
      profile.bestSpeed = Math.max(profile.bestSpeed, result.speed);
      profile.bestAccuracy = Math.max(profile.bestAccuracy, result.accuracy);
      if (!profile.bestScores) profile.bestScores = { cpu: 0, online1v1: 0, custom: 0 };
      if (result.score) profile.bestScores.cpu = Math.max(profile.bestScores.cpu || 0, result.score);
      this.saveProfile(profile);
      return { rankings: rankings, profile: profile };
    },
    clearRankings: function () { save(KEYS.rankings, []); }
  };
})(typeof window !== "undefined" ? window : globalThis);
