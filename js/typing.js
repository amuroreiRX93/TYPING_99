/* TYPING 99 - ローマ字タイピング判定エンジン
   かな列を「かな単位」ごとに分解し、各単位に複数のローマ字表記を持たせる。
   入力判定は NFA（状態集合）で行うため、ん=n/nn、し=shi/si のような
   曖昧な表記も途中で確定させずに両方を受け付けられる。 */
(function (global) {
  "use strict";
  var T99 = global.T99 = global.T99 || {};

  /* かな1文字 → ローマ字候補（先頭が代表表記） */
  var KANA = {
    "あ": ["a"], "い": ["i"], "う": ["u"], "え": ["e"], "お": ["o"],
    "か": ["ka"], "き": ["ki"], "く": ["ku"], "け": ["ke"], "こ": ["ko"],
    "さ": ["sa"], "し": ["shi", "si"], "す": ["su"], "せ": ["se"], "そ": ["so"],
    "た": ["ta"], "ち": ["chi", "ti"], "つ": ["tsu", "tu"], "て": ["te"], "と": ["to"],
    "な": ["na"], "に": ["ni"], "ぬ": ["nu"], "ね": ["ne"], "の": ["no"],
    "は": ["ha", "wa"], "ひ": ["hi"], "ふ": ["fu", "hu"], "へ": ["he", "e"], "ほ": ["ho"],
    "ま": ["ma"], "み": ["mi"], "む": ["mu"], "め": ["me"], "も": ["mo"],
    "や": ["ya"], "ゆ": ["yu"], "よ": ["yo"],
    "ら": ["ra"], "り": ["ri"], "る": ["ru"], "れ": ["re"], "ろ": ["ro"],
    "わ": ["wa"], "を": ["wo", "o"], "ん": ["n", "nn"],
    "が": ["ga"], "ぎ": ["gi"], "ぐ": ["gu"], "げ": ["ge"], "ご": ["go"],
    "ざ": ["za"], "じ": ["ji", "zi"], "ず": ["zu"], "ぜ": ["ze"], "ぞ": ["zo"],
    "だ": ["da"], "ぢ": ["di", "ji"], "づ": ["du", "zu", "dzu"], "で": ["de"], "ど": ["do"],
    "ば": ["ba"], "び": ["bi"], "ぶ": ["bu"], "べ": ["be"], "ぼ": ["bo"],
    "ぱ": ["pa"], "ぴ": ["pi"], "ぷ": ["pu"], "ぺ": ["pe"], "ぽ": ["po"],
    "ぁ": ["xa", "la"], "ぃ": ["xi", "li"], "ぅ": ["xu", "lu"], "ぇ": ["xe", "le"], "ぉ": ["xo", "lo"],
    "ゃ": ["xya", "lya"], "ゅ": ["xyu", "lyu"], "ょ": ["xyo", "lyo"], "ゎ": ["xwa", "lwa"]
  };

  /* 拗音・外来音（2文字で1単位） */
  var COMBO = {
    "きゃ": ["kya"], "きゅ": ["kyu"], "きょ": ["kyo"],
    "しゃ": ["sha", "sya"], "しゅ": ["shu", "syu"], "しょ": ["sho", "syo"],
    "ちゃ": ["cha", "tya", "cya"], "ちゅ": ["chu", "tyu", "cyu"], "ちょ": ["cho", "tyo", "cyo"],
    "にゃ": ["nya"], "にゅ": ["nyu"], "にょ": ["nyo"],
    "ひゃ": ["hya"], "ひゅ": ["hyu"], "ひょ": ["hyo"],
    "みゃ": ["mya"], "みゅ": ["myu"], "みょ": ["myo"],
    "りゃ": ["rya"], "りゅ": ["ryu"], "りょ": ["ryo"],
    "ぎゃ": ["gya"], "ぎゅ": ["gyu"], "ぎょ": ["gyo"],
    "じゃ": ["ja", "jya", "zya"], "じゅ": ["ju", "jyu", "zyu"], "じょ": ["jo", "jyo", "zyo"],
    "ぢゃ": ["dya", "ja"], "ぢゅ": ["dyu", "ju"], "ぢょ": ["dyo", "jo"],
    "びゃ": ["bya"], "びゅ": ["byu"], "びょ": ["byo"],
    "ぴゃ": ["pya"], "ぴゅ": ["pyu"], "ぴょ": ["pyo"],
    "ふぁ": ["fa"], "ふぃ": ["fi"], "ふぇ": ["fe"], "ふぉ": ["fo"],
    "うぃ": ["wi"], "うぇ": ["we"], "うぉ": ["wo"],
    "てぃ": ["ti"], "でぃ": ["di"], "とぅ": ["tu"], "どぅ": ["du"],
    "つぁ": ["tsa"], "つぃ": ["tsi"], "つぇ": ["tse"], "つぉ": ["tso"],
    "しぇ": ["she", "sye"], "ちぇ": ["che", "tye"], "じぇ": ["je", "jye", "zye"]
  };

  var SKIP = { "、": 1, "。": 1, "・": 1, " ": 1, "　": 1, "！": 1, "？": 1 };

  /* かな列 → 単位配列 [{kana, options}] */
  function tokenize(kana) {
    var units = [];
    var i = 0;
    while (i < kana.length) {
      var ch = kana[i];
      if (SKIP[ch]) { i++; continue; }
      var two = kana.substr(i, 2);
      if (COMBO[two]) { units.push({ kana: two, options: COMBO[two].slice() }); i += 2; continue; }
      if (ch === "っ") { units.push({ kana: "っ", options: null }); i++; continue; } /* 後で決定 */
      if (ch === "ー") { units.push({ kana: "ー", options: null }); i++; continue; }
      if (KANA[ch]) { units.push({ kana: ch, options: KANA[ch].slice() }); i++; continue; }
      i++; /* 未知の文字は読み飛ばす */
    }
    /* っ：次の単位の頭子音を重ねる方式 + xtu/ltu 方式 */
    for (var j = 0; j < units.length; j++) {
      if (units[j].kana === "っ") {
        var opts = [];
        var next = units[j + 1];
        if (next && next.options) {
          next.options.forEach(function (o) {
            var head = o[0];
            if ("aiueon".indexOf(head) === -1 && opts.indexOf(head) === -1) opts.push(head);
            /* っちゃ = tcha のようなヘボン式の重ね方も受け付ける */
            if (o.indexOf("ch") === 0 && opts.indexOf("t") === -1) opts.push("t");
          });
        }
        opts.push("xtu", "ltu", "xtsu", "ltsu");
        units[j].options = opts;
      }
      if (units[j].kana === "ー") {
        var prev = units[j - 1];
        var vowel = null;
        if (prev && prev.options) {
          var rep = prev.options[0];
          vowel = rep[rep.length - 1];
          if ("aiueo".indexOf(vowel) === -1) vowel = null;
        }
        units[j].options = vowel ? ["-", vowel] : ["-"];
      }
    }
    return units;
  }

  /* 1問分の入力状態 */
  function TypingSession(prompt) {
    this.prompt = prompt;
    this.units = tokenize(prompt.kana);
    this.states = {};           /* "単位index:入力済み部分" の集合 */
    this.states["0:"] = true;
    this.typed = "";            /* 正しく入力された文字列 */
    this.done = this.units.length === 0;
    this.startedAt = null;
  }

  TypingSession.prototype._closure = function (states) {
    /* 単位が完成している状態からは、次の単位の先頭へ進める */
    var changed = true;
    while (changed) {
      changed = false;
      for (var key in states) {
        var idx = key.indexOf(":");
        var unitIndex = parseInt(key.slice(0, idx), 10);
        var partial = key.slice(idx + 1);
        if (unitIndex < this.units.length &&
            this.units[unitIndex].options.indexOf(partial) !== -1) {
          var nextKey = (unitIndex + 1) + ":";
          if (!states[nextKey]) { states[nextKey] = true; changed = true; }
        }
      }
    }
    return states;
  };

  /* 1文字入力。正しければ true、ミスなら false */
  TypingSession.prototype.input = function (ch) {
    if (this.done) return false;
    if (this.startedAt === null) this.startedAt = Date.now();
    var current = this._closure(Object.assign({}, this.states));
    var next = {};
    for (var key in current) {
      var idx = key.indexOf(":");
      var unitIndex = parseInt(key.slice(0, idx), 10);
      var partial = key.slice(idx + 1);
      if (unitIndex >= this.units.length) continue;
      var options = this.units[unitIndex].options;
      for (var k = 0; k < options.length; k++) {
        if (options[k].indexOf(partial + ch) === 0) {
          next[unitIndex + ":" + (partial + ch)] = true;
        }
      }
    }
    if (Object.keys(next).length === 0) return false;
    this.states = this._closure(next);
    this.typed += ch;
    if (this.states[this.units.length + ":"]) this.done = true;
    return true;
  };

  /* 表示用：入力済み / 現在の1文字 / 残り（代表表記） */
  TypingSession.prototype.display = function () {
    var states = this._closure(Object.assign({}, this.states));
    var best = null;
    for (var key in states) {
      var idx = key.indexOf(":");
      var unitIndex = parseInt(key.slice(0, idx), 10);
      var partial = key.slice(idx + 1);
      var score = unitIndex * 100 + partial.length;
      if (!best || score > best.score) best = { unitIndex: unitIndex, partial: partial, score: score };
    }
    var rest = "";
    if (best && best.unitIndex < this.units.length) {
      var unit = this.units[best.unitIndex];
      var guide = unit.options[0];
      for (var k = 0; k < unit.options.length; k++) {
        if (unit.options[k].indexOf(best.partial) === 0) { guide = unit.options[k]; break; }
      }
      rest += guide.slice(best.partial.length);
      for (var j = best.unitIndex + 1; j < this.units.length; j++) {
        rest += this.units[j].options[0];
      }
    }
    return {
      typed: this.typed,
      current: rest.slice(0, 1),
      rest: rest.slice(1),
      guideLength: this.typed.length + rest.length
    };
  };

  /* 代表表記の総文字数（制限時間・攻撃力の計算用） */
  TypingSession.prototype.guideLength = function () {
    return this.units.reduce(function (sum, u) { return sum + u.options[0].length; }, 0);
  };

  T99.tokenizeKana = tokenize;
  T99.TypingSession = TypingSession;
})(typeof window !== "undefined" ? window : globalThis);
