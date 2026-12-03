"use strict";

/**
 * src/lib/actions.js の ImageDownloader の cognitive complexity が高い純粋関数のテスト。
 * detectHost / xOriginalUrl / isAllowedFetchUrl / _mimeToExt が対象（その他は cccc 基準以下のため書かない）。
 * 1 例 1 テスト。
 *
 * 実行: `bun test ./test/actions-image-downloader.test.js`
 */

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const G = require("./_load-actions");

const ID = G.ImageDownloader;

describe("ImageDownloader.detectHost", () => {
  const detect = (loc) => ID.detectHost(loc);

  it("instagram.com", () => { assert.equal(detect({ hostname: "instagram.com" }), "instagram"); });
  it("instagram のサブドメイン", () => { assert.equal(detect({ hostname: "www.instagram.com" }), "instagram"); });
  it("大文字混じりの instagram", () => { assert.equal(detect({ hostname: "Instagram.COM" }), "instagram"); });
  it("tiktok.com", () => { assert.equal(detect({ hostname: "tiktok.com" }), "tiktok"); });
  it("tiktok のサブドメイン", () => { assert.equal(detect({ hostname: "www.tiktok.com" }), "tiktok"); });
  it("x.com", () => { assert.equal(detect({ hostname: "x.com" }), "x"); });
  it("x.com のサブドメイン", () => { assert.equal(detect({ hostname: "www.x.com" }), "x"); });
  it("twitter.com", () => { assert.equal(detect({ hostname: "twitter.com" }), "x"); });
  it("twitter.com のサブドメイン", () => { assert.equal(detect({ hostname: "mobile.twitter.com" }), "x"); });
  it("非対応ホスト（youtube.com）", () => { assert.equal(detect({ hostname: "youtube.com" }), null); });
  it("非対応ホスト（example.com）", () => { assert.equal(detect({ hostname: "example.com" }), null); });
  it("instagram を名前の一部に含む別ドメイン", () => { assert.equal(detect({ hostname: "fake-instagram.com" }), null); });
  it("instagram.com を前置きに持つ別ドメイン", () => { assert.equal(detect({ hostname: "instagram.com.evil.com" }), null); });
  it("tiktok.com を前置きに持つ別ドメイン", () => { assert.equal(detect({ hostname: "tiktok.com.evil.com" }), null); });
  it("x.com を名前の一部に含む別ドメイン", () => { assert.equal(detect({ hostname: "fake-x.com" }), null); });
  it("x.com を前置きに持つ別ドメイン", () => { assert.equal(detect({ hostname: "x.com.evil.com" }), null); });
  it("twitter.com を前置きに持つ別ドメイン", () => { assert.equal(detect({ hostname: "twitter.com.evil.com" }), null); });
  it("null", () => { assert.equal(detect(null), null); });
  it("undefined", () => { assert.equal(detect(undefined), null); });
  it("hostname の無いオブジェクト", () => { assert.equal(detect({}), null); });
  it("hostname が文字列でない", () => { assert.equal(detect({ hostname: 123 }), null); });
});

describe("ImageDownloader.xOriginalUrl", () => {
  const orig = (input) => ID.xOriginalUrl(input);

  describe("orig の URL に揃える", () => {
    it("format クエリ付き", () => {
      assert.equal(orig("https://pbs.twimg.com/media/AbC_123-xy?format=png&name=small"), "https://pbs.twimg.com/media/AbC_123-xy?format=png&name=orig");
    });
    it("拡張子とサイズ接尾辞", () => {
      assert.equal(orig("https://pbs.twimg.com/media/AbC_123-xy.png:large"), "https://pbs.twimg.com/media/AbC_123-xy?format=png&name=orig");
    });
    it("拡張子だけ", () => {
      assert.equal(orig("https://pbs.twimg.com/media/AbC_123-xy.png"), "https://pbs.twimg.com/media/AbC_123-xy?format=png&name=orig");
    });
    it("jpeg の拡張子", () => { assert.equal(orig("https://pbs.twimg.com/media/AbC.jpeg"), "https://pbs.twimg.com/media/AbC?format=jpeg&name=orig"); });
    it("大文字の拡張子は小文字にする", () => { assert.equal(orig("https://pbs.twimg.com/media/AbC.JPG"), "https://pbs.twimg.com/media/AbC?format=jpg&name=orig"); });
    it("寸法の接尾辞", () => { assert.equal(orig("https://pbs.twimg.com/media/AbC.webp:900x900"), "https://pbs.twimg.com/media/AbC?format=webp&name=orig"); });
    it("format クエリが拡張子より優先", () => {
      assert.equal(orig("https://pbs.twimg.com/media/AbC.png?format=webp"), "https://pbs.twimg.com/media/AbC?format=webp&name=orig");
    });
    it("追跡パラメータと fragment を捨てる", () => {
      assert.equal(orig("https://pbs.twimg.com/media/AbC?name=4096x4096&format=webp&tracking=removed#fragment"), "https://pbs.twimg.com/media/AbC?format=webp&name=orig");
    });
  });

  describe("保存候補にしない（null）", () => {
    it("null", () => { assert.equal(orig(null), null); });
    it("文字列でない値", () => { assert.equal(orig({}), null); });
    it("URL として解釈できない文字列", () => { assert.equal(orig("not a url"), null); });
    it("プロフィール画像", () => { assert.equal(orig("https://pbs.twimg.com/profile_images/abc/a.jpg"), null); });
    it("動画サムネイル", () => { assert.equal(orig("https://pbs.twimg.com/ext_tw_video_thumb/abc/a.jpg"), null); });
    it("format が svg", () => { assert.equal(orig("https://pbs.twimg.com/media/abc?format=svg"), null); });
    it("format が gif", () => { assert.equal(orig("https://pbs.twimg.com/media/abc?format=gif"), null); });
    it("形式が分からない", () => { assert.equal(orig("https://pbs.twimg.com/media/abc"), null); });
    it("http", () => { assert.equal(orig("http://pbs.twimg.com/media/abc.jpg"), null); });
    it("ポート付き", () => { assert.equal(orig("https://pbs.twimg.com:444/media/abc.jpg"), null); });
    it("ユーザー情報付き", () => { assert.equal(orig("https://user:pass@pbs.twimg.com/media/abc.jpg"), null); });
    it("パスワードだけ付き", () => { assert.equal(orig("https://:pass@pbs.twimg.com/media/abc.jpg"), null); });
    it("ホストを前置きにした別ドメイン", () => { assert.equal(orig("https://pbs.twimg.com.evil.com/media/abc.jpg"), null); });
    it("ホストのサブドメイン", () => { assert.equal(orig("https://evil.pbs.twimg.com/media/abc.jpg"), null); });
    it("別ホスト", () => { assert.equal(orig("https://example.com/media/abc.jpg"), null); });
    it("エンコードされたスラッシュ入りの識別子", () => { assert.equal(orig("https://pbs.twimg.com/media/abc%2Fother.jpg"), null); });
    it("未知のサイズ接尾辞", () => { assert.equal(orig("https://pbs.twimg.com/media/abc.jpg:huge"), null); });
  });
});

describe("ImageDownloader.isAllowedFetchUrl", () => {
  const allow = (host, url) => ID.isAllowedFetchUrl(host, url);

  describe("instagram", () => {
    it("許可: scontent.cdninstagram.com", () => { assert.equal(allow("instagram", "https://scontent.cdninstagram.com/v/foo.jpg"), true); });
    it("許可: scontent-nrt1-1.cdninstagram.com", () => { assert.equal(allow("instagram", "https://scontent-nrt1-1.cdninstagram.com/v/foo.jpg"), true); });
    it("許可: 大文字の hostname は小文字にして照合する", () => { assert.equal(allow("instagram", "https://SCONTENT.cdninstagram.com/v/foo.jpg"), true); });
    it("許可: http も許可する", () => { assert.equal(allow("instagram", "http://scontent.cdninstagram.com/v/foo.jpg"), true); });
    it("許可: scontent-*.fna.fbcdn.net", () => { assert.equal(allow("instagram", "https://scontent-nrt1-1.fna.fbcdn.net/v/foo.jpg"), true); });
    it("許可: scontent.<pop>-<n>.fna.fbcdn.net", () => { assert.equal(allow("instagram", "https://scontent.iad3-2.fna.fbcdn.net/x.jpg"), true); });
    it("許可: scontent-*.fbcdn.net（1 段）", () => { assert.equal(allow("instagram", "https://scontent-iad3-1.fbcdn.net/x.jpg"), true); });
    it("許可: scontent-*.fbcdn.net（ハイフン 2 つ）", () => { assert.equal(allow("instagram", "https://scontent-foo-bar.fbcdn.net/x.jpg"), true); });
    it("許可: scontent-*.cdninstagram.com（ハイフン 2 つ）", () => { assert.equal(allow("instagram", "https://scontent-foo-bar.cdninstagram.com/foo.jpg"), true); });

    it("拒否: 無関係な CDN", () => { assert.equal(allow("instagram", "https://i.ytimg.com/foo.jpg"), false); });
    it("拒否: 攻撃者のドメイン", () => { assert.equal(allow("instagram", "https://attacker.com/log"), false); });
    it("拒否: cdninstagram.com の任意サブドメイン", () => { assert.equal(allow("instagram", "https://tracker.cdninstagram.com/log"), false); });
    it("拒否: cdninstagram.com の認証用サブドメイン", () => { assert.equal(allow("instagram", "https://auth.cdninstagram.com/oauth"), false); });
    it("拒否: cdninstagram.com の攻撃者用サブドメイン", () => { assert.equal(allow("instagram", "https://attacker.cdninstagram.com/exfil"), false); });
    it("拒否: fbcdn.net の多段サブドメイン", () => { assert.equal(allow("instagram", "https://evil.attacker.fbcdn.net/x.jpg"), false); });
    it("拒否: fbcdn.net の 4 段サブドメイン", () => { assert.equal(allow("instagram", "https://a.b.c.fbcdn.net/x.jpg"), false); });
    it("拒否: scontent 以外の fna", () => { assert.equal(allow("instagram", "https://evil.fna.fbcdn.net/x.jpg"), false); });
    it("拒否: fbcdn.net の追跡用サブドメイン", () => { assert.equal(allow("instagram", "https://tracking.fbcdn.net/pixel.png"), false); });
    it("拒否: fbcdn.net の動画用サブドメイン", () => { assert.equal(allow("instagram", "https://video.fbcdn.net/clip.mp4"), false); });
    it("拒否: fbcdn.net の分析用サブドメイン", () => { assert.equal(allow("instagram", "https://analytics.fbcdn.net/x.png"), false); });
    it("拒否: 許可ホストでも ftp", () => { assert.equal(allow("instagram", "ftp://scontent.cdninstagram.com/foo.jpg"), false); });
  });

  describe("tiktok", () => {
    it("許可: p16-sign-sg.tiktokcdn.com", () => { assert.equal(allow("tiktok", "https://p16-sign-sg.tiktokcdn.com/foo.jpg"), true); });
    it("許可: p19-pu-sign-useast.tiktokcdn-us.com", () => { assert.equal(allow("tiktok", "https://p19-pu-sign-useast.tiktokcdn-us.com/foo.jpg"), true); });
    it("許可: p-sign.tiktokcdn.com（番号なし）", () => { assert.equal(allow("tiktok", "https://p-sign.tiktokcdn.com/foo.jpg"), true); });
    it("許可: p77.tiktokcdn.com（p<数字> だけ）", () => { assert.equal(allow("tiktok", "https://p77.tiktokcdn.com/foo.jpg"), true); });

    it("拒否: ハイフン直結の偽装ドメイン", () => { assert.equal(allow("tiktok", "https://attacker-tiktokcdn.com/foo.jpg"), false); });
    it("拒否: 無関係な CDN", () => { assert.equal(allow("tiktok", "https://i.ytimg.com/foo.jpg"), false); });
    it("拒否: 任意サブドメイン（evil）", () => { assert.equal(allow("tiktok", "https://evil.tiktokcdn.com/foo.jpg"), false); });
    it("拒否: 任意サブドメイン（tracking, us）", () => { assert.equal(allow("tiktok", "https://tracking.tiktokcdn-us.com/foo.jpg"), false); });
    it("拒否: 任意サブドメイン（static）", () => { assert.equal(allow("tiktok", "https://static.tiktokcdn.com/foo.jpg"), false); });
  });

  describe("x", () => {
    it("許可: orig の保存候補 URL", () => { assert.equal(allow("x", "https://pbs.twimg.com/media/abc?format=jpg&name=orig"), true); });
    it("拒否: サイズが orig でない", () => { assert.equal(allow("x", "https://pbs.twimg.com/media/abc?format=jpg&name=large"), false); });
    it("拒否: 余分なクエリ付き", () => { assert.equal(allow("x", "https://pbs.twimg.com/media/abc?format=jpg&name=orig&url=https://evil.com"), false); });
    it("拒否: プロフィール画像", () => { assert.equal(allow("x", "https://pbs.twimg.com/profile_images/abc/a.jpg"), false); });
  });

  describe("host と URL の検証", () => {
    it("未知の host", () => { assert.equal(allow("evil_site", "https://scontent.cdninstagram.com/foo.jpg"), false); });
    it("廃止した youtube host", () => { assert.equal(allow("youtube", "https://i.ytimg.com/vi/abc/maxresdefault.jpg"), false); });
    it("host が null", () => { assert.equal(allow(null, "https://scontent.cdninstagram.com/foo.jpg"), false); });
    it("URL が null", () => { assert.equal(allow("instagram", null), false); });
    it("URL が空文字", () => { assert.equal(allow("instagram", ""), false); });
    it("URL が undefined", () => { assert.equal(allow("instagram", undefined), false); });
    it("URL が文字列でない", () => { assert.equal(allow("instagram", 5), false); });
    it("URL として解釈できない", () => { assert.equal(allow("instagram", "not a url"), false); });
    it("X の URL が null", () => { assert.equal(allow("x", null), false); });
  });
});

describe("ImageDownloader._mimeToExt", () => {
  const ext = (mime) => ID._mimeToExt(mime);

  it("image/jpeg", () => { assert.equal(ext("image/jpeg"), "jpg"); });
  it("image/jpg", () => { assert.equal(ext("image/jpg"), "jpg"); });
  it("image/png", () => { assert.equal(ext("image/png"), "png"); });
  it("image/webp", () => { assert.equal(ext("image/webp"), "webp"); });
  it("image/gif", () => { assert.equal(ext("image/gif"), "gif"); });
  it("image/heic", () => { assert.equal(ext("image/heic"), "heic"); });
  it("大文字の MIME", () => { assert.equal(ext("IMAGE/PNG"), "png"); });
  it("未知の MIME は jpg", () => { assert.equal(ext("application/octet-stream"), "jpg"); });
  it("空文字は jpg", () => { assert.equal(ext(""), "jpg"); });
  it("undefined は jpg", () => { assert.equal(ext(undefined), "jpg"); });
  it("null は jpg", () => { assert.equal(ext(null), "jpg"); });
  it("文字列でない値は jpg", () => { assert.equal(ext(5), "jpg"); });
});
