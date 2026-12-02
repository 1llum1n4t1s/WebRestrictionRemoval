"use strict";

/**
 * src/lib/actions.js の ImageDownloader の cognitive complexity が高い純粋関数のテスト。
 * detectHost / xOriginalUrl / isAllowedFetchUrl / _mimeToExt が対象（その他は cccc 基準以下のため書かない）。
 *
 * 実行: `bun test ./test/actions-image-downloader.test.js`
 */

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const G = require("./_load-actions");

const ID = G.ImageDownloader;

describe("ImageDownloader.detectHost", () => {
  const cases = [
    ["instagram.com", { hostname: "instagram.com" }, "instagram"],
    ["instagram のサブドメイン", { hostname: "www.instagram.com" }, "instagram"],
    ["大文字混じりの instagram", { hostname: "Instagram.COM" }, "instagram"],
    ["tiktok.com", { hostname: "tiktok.com" }, "tiktok"],
    ["tiktok のサブドメイン", { hostname: "www.tiktok.com" }, "tiktok"],
    ["x.com", { hostname: "x.com" }, "x"],
    ["x.com のサブドメイン", { hostname: "www.x.com" }, "x"],
    ["twitter.com", { hostname: "twitter.com" }, "x"],
    ["twitter.com のサブドメイン", { hostname: "mobile.twitter.com" }, "x"],
    ["非対応ホスト（youtube.com）", { hostname: "youtube.com" }, null],
    ["非対応ホスト（example.com）", { hostname: "example.com" }, null],
    ["instagram を名前の一部に含む別ドメイン", { hostname: "fake-instagram.com" }, null],
    ["instagram.com を前置きに持つ別ドメイン", { hostname: "instagram.com.evil.com" }, null],
    ["tiktok.com を前置きに持つ別ドメイン", { hostname: "tiktok.com.evil.com" }, null],
    ["x.com を名前の一部に含む別ドメイン", { hostname: "fake-x.com" }, null],
    ["x.com を前置きに持つ別ドメイン", { hostname: "x.com.evil.com" }, null],
    ["twitter.com を前置きに持つ別ドメイン", { hostname: "twitter.com.evil.com" }, null],
    ["null", null, null],
    ["undefined", undefined, null],
    ["hostname の無いオブジェクト", {}, null],
    ["hostname が文字列でない", { hostname: 123 }, null],
  ];
  for (const [name, loc, expected] of cases) {
    it(name, () => {
      assert.equal(ID.detectHost(loc), expected);
    });
  }
});

describe("ImageDownloader.xOriginalUrl", () => {
  describe("orig の URL に揃える", () => {
    const cases = [
      ["format クエリ付き", "https://pbs.twimg.com/media/AbC_123-xy?format=png&name=small", "https://pbs.twimg.com/media/AbC_123-xy?format=png&name=orig"],
      ["拡張子とサイズ接尾辞", "https://pbs.twimg.com/media/AbC_123-xy.png:large", "https://pbs.twimg.com/media/AbC_123-xy?format=png&name=orig"],
      ["拡張子だけ", "https://pbs.twimg.com/media/AbC_123-xy.png", "https://pbs.twimg.com/media/AbC_123-xy?format=png&name=orig"],
      ["jpeg の拡張子", "https://pbs.twimg.com/media/AbC.jpeg", "https://pbs.twimg.com/media/AbC?format=jpeg&name=orig"],
      ["大文字の拡張子は小文字にする", "https://pbs.twimg.com/media/AbC.JPG", "https://pbs.twimg.com/media/AbC?format=jpg&name=orig"],
      ["寸法の接尾辞", "https://pbs.twimg.com/media/AbC.webp:900x900", "https://pbs.twimg.com/media/AbC?format=webp&name=orig"],
      ["format クエリが拡張子より優先", "https://pbs.twimg.com/media/AbC.png?format=webp", "https://pbs.twimg.com/media/AbC?format=webp&name=orig"],
      ["追跡パラメータと fragment を捨てる", "https://pbs.twimg.com/media/AbC?name=4096x4096&format=webp&tracking=removed#fragment", "https://pbs.twimg.com/media/AbC?format=webp&name=orig"],
    ];
    for (const [name, input, expected] of cases) {
      it(name, () => assert.equal(ID.xOriginalUrl(input), expected));
    }
  });

  describe("保存候補にしない（null）", () => {
    const cases = [
      ["null", null],
      ["文字列でない値", {}],
      ["URL として解釈できない文字列", "not a url"],
      ["プロフィール画像", "https://pbs.twimg.com/profile_images/abc/a.jpg"],
      ["動画サムネイル", "https://pbs.twimg.com/ext_tw_video_thumb/abc/a.jpg"],
      ["format が svg", "https://pbs.twimg.com/media/abc?format=svg"],
      ["format が gif", "https://pbs.twimg.com/media/abc?format=gif"],
      ["形式が分からない", "https://pbs.twimg.com/media/abc"],
      ["http", "http://pbs.twimg.com/media/abc.jpg"],
      ["ポート付き", "https://pbs.twimg.com:444/media/abc.jpg"],
      ["ユーザー情報付き", "https://user:pass@pbs.twimg.com/media/abc.jpg"],
      ["パスワードだけ付き", "https://:pass@pbs.twimg.com/media/abc.jpg"],
      ["ホストを前置きにした別ドメイン", "https://pbs.twimg.com.evil.com/media/abc.jpg"],
      ["ホストのサブドメイン", "https://evil.pbs.twimg.com/media/abc.jpg"],
      ["別ホスト", "https://example.com/media/abc.jpg"],
      ["エンコードされたスラッシュ入りの識別子", "https://pbs.twimg.com/media/abc%2Fother.jpg"],
      ["未知のサイズ接尾辞", "https://pbs.twimg.com/media/abc.jpg:huge"],
    ];
    for (const [name, input] of cases) {
      it(name, () => assert.equal(ID.xOriginalUrl(input), null));
    }
  });
});

describe("ImageDownloader.isAllowedFetchUrl", () => {
  const allow = (host, url) => ID.isAllowedFetchUrl(host, url);

  describe("instagram", () => {
    const allowed = [
      ["scontent.cdninstagram.com", "https://scontent.cdninstagram.com/v/foo.jpg"],
      ["scontent-nrt1-1.cdninstagram.com", "https://scontent-nrt1-1.cdninstagram.com/v/foo.jpg"],
      ["大文字の hostname は小文字にして照合する", "https://SCONTENT.cdninstagram.com/v/foo.jpg"],
      ["http も許可する", "http://scontent.cdninstagram.com/v/foo.jpg"],
      ["scontent-*.fna.fbcdn.net", "https://scontent-nrt1-1.fna.fbcdn.net/v/foo.jpg"],
      ["scontent.<pop>-<n>.fna.fbcdn.net", "https://scontent.iad3-2.fna.fbcdn.net/x.jpg"],
      ["scontent-*.fbcdn.net（1 段）", "https://scontent-iad3-1.fbcdn.net/x.jpg"],
      ["scontent-*.fbcdn.net（ハイフン 2 つ）", "https://scontent-foo-bar.fbcdn.net/x.jpg"],
      ["scontent-*.cdninstagram.com（ハイフン 2 つ）", "https://scontent-foo-bar.cdninstagram.com/foo.jpg"],
    ];
    for (const [name, url] of allowed) {
      it(`許可: ${name}`, () => assert.equal(allow("instagram", url), true));
    }

    const rejected = [
      ["無関係な CDN", "https://i.ytimg.com/foo.jpg"],
      ["攻撃者のドメイン", "https://attacker.com/log"],
      ["cdninstagram.com の任意サブドメイン", "https://tracker.cdninstagram.com/log"],
      ["cdninstagram.com の認証用サブドメイン", "https://auth.cdninstagram.com/oauth"],
      ["cdninstagram.com の攻撃者用サブドメイン", "https://attacker.cdninstagram.com/exfil"],
      ["fbcdn.net の多段サブドメイン", "https://evil.attacker.fbcdn.net/x.jpg"],
      ["fbcdn.net の 4 段サブドメイン", "https://a.b.c.fbcdn.net/x.jpg"],
      ["scontent 以外の fna", "https://evil.fna.fbcdn.net/x.jpg"],
      ["fbcdn.net の追跡用サブドメイン", "https://tracking.fbcdn.net/pixel.png"],
      ["fbcdn.net の動画用サブドメイン", "https://video.fbcdn.net/clip.mp4"],
      ["fbcdn.net の分析用サブドメイン", "https://analytics.fbcdn.net/x.png"],
      ["許可ホストでも ftp", "ftp://scontent.cdninstagram.com/foo.jpg"],
    ];
    for (const [name, url] of rejected) {
      it(`拒否: ${name}`, () => assert.equal(allow("instagram", url), false));
    }
  });

  describe("tiktok", () => {
    const allowed = [
      ["p16-sign-sg.tiktokcdn.com", "https://p16-sign-sg.tiktokcdn.com/foo.jpg"],
      ["p19-pu-sign-useast.tiktokcdn-us.com", "https://p19-pu-sign-useast.tiktokcdn-us.com/foo.jpg"],
      ["p-sign.tiktokcdn.com（番号なし）", "https://p-sign.tiktokcdn.com/foo.jpg"],
      ["p77.tiktokcdn.com（p<数字> だけ）", "https://p77.tiktokcdn.com/foo.jpg"],
    ];
    for (const [name, url] of allowed) {
      it(`許可: ${name}`, () => assert.equal(allow("tiktok", url), true));
    }

    const rejected = [
      ["ハイフン直結の偽装ドメイン", "https://attacker-tiktokcdn.com/foo.jpg"],
      ["無関係な CDN", "https://i.ytimg.com/foo.jpg"],
      ["任意サブドメイン（evil）", "https://evil.tiktokcdn.com/foo.jpg"],
      ["任意サブドメイン（tracking, us）", "https://tracking.tiktokcdn-us.com/foo.jpg"],
      ["任意サブドメイン（static）", "https://static.tiktokcdn.com/foo.jpg"],
    ];
    for (const [name, url] of rejected) {
      it(`拒否: ${name}`, () => assert.equal(allow("tiktok", url), false));
    }
  });

  describe("x", () => {
    it("許可: orig の保存候補 URL", () => {
      assert.equal(allow("x", "https://pbs.twimg.com/media/abc?format=jpg&name=orig"), true);
    });

    it("拒否: サイズが orig でない", () => {
      assert.equal(allow("x", "https://pbs.twimg.com/media/abc?format=jpg&name=large"), false);
    });

    it("拒否: 余分なクエリ付き", () => {
      assert.equal(allow("x", "https://pbs.twimg.com/media/abc?format=jpg&name=orig&url=https://evil.com"), false);
    });

    it("拒否: プロフィール画像", () => {
      assert.equal(allow("x", "https://pbs.twimg.com/profile_images/abc/a.jpg"), false);
    });
  });

  describe("host と URL の検証", () => {
    const cases = [
      ["未知の host", "evil_site", "https://scontent.cdninstagram.com/foo.jpg"],
      ["廃止した youtube host", "youtube", "https://i.ytimg.com/vi/abc/maxresdefault.jpg"],
      ["host が null", null, "https://scontent.cdninstagram.com/foo.jpg"],
      ["URL が null", "instagram", null],
      ["URL が空文字", "instagram", ""],
      ["URL が undefined", "instagram", undefined],
      ["URL が文字列でない", "instagram", 5],
      ["URL として解釈できない", "instagram", "not a url"],
      ["X の URL が null", "x", null],
    ];
    for (const [name, host, url] of cases) {
      it(name, () => assert.equal(allow(host, url), false));
    }
  });
});

describe("ImageDownloader._mimeToExt", () => {
  const cases = [
    ["image/jpeg", "image/jpeg", "jpg"],
    ["image/jpg", "image/jpg", "jpg"],
    ["image/png", "image/png", "png"],
    ["image/webp", "image/webp", "webp"],
    ["image/gif", "image/gif", "gif"],
    ["image/heic", "image/heic", "heic"],
    ["大文字の MIME", "IMAGE/PNG", "png"],
    ["未知の MIME は jpg", "application/octet-stream", "jpg"],
    ["空文字は jpg", "", "jpg"],
    ["undefined は jpg", undefined, "jpg"],
    ["null は jpg", null, "jpg"],
    ["文字列でない値は jpg", 5, "jpg"],
  ];
  for (const [name, mime, expected] of cases) {
    it(name, () => assert.equal(ID._mimeToExt(mime), expected));
  }
});
