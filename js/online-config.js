/* TYPING 99 - オンライン接続設定
   Supabase プロジェクト作成後、Project URL と anon (publishable) key を設定する。
   anon key は公開前提のキーで、アクセス制御は Supabase 側の RLS で行う。
   service_role key などの秘密鍵は絶対にここへ書かないこと。
   未設定の間はオンライン機能は「オンラインサービス未接続」として動作する。 */
(function (global) {
  "use strict";
  var T99 = global.T99 = global.T99 || {};
  T99.ONLINE_CONFIG = {
    supabaseUrl: "https://ehspzsmqqqhhndwjdmgz.supabase.co",      /* 例: "https://xxxxxxxx.supabase.co" */
    supabaseAnonKey: "sb_publishable_cvUqBsCoU02JDAdWlwC0gQ_UQAyXZLX",  /* anon / publishable key（公開用） */
    matchServerUrl: "wss://typing99-match.zerokin1124.workers.dev/ws"    /* 将来: Cloudflare Workers の WebSocket URL（wss://...） */
  };
})(typeof window !== "undefined" ? window : globalThis);
