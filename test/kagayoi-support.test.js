"use strict";

/**
 * お問い合わせ / 評価ボタンの組み込み確認（契約・正本一致のテスト）。
 *
 * 部品の正本は Kagayoi.Support（public/assets/contact-form.js と
 * clients/chrome-extension/support-footer.js）で、この拡張には逐語コピーを同梱している。
 * ここでは「同梱漏れ」「読み込み順の崩れ」「product-id の書き間違い」を止める。
 * 部品そのものの挙動は Kagayoi.Support 側のテストが見る。
 * 描画は kagayoi-support-footer.test.js が見る。
 */

const { describe, it, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { tmpdir } = require("node:os");
const { spawnSync } = require("node:child_process");

const ROOT = path.join(__dirname, "..");
const SETTINGS_HTML = "src/popup/popup.html";
const PRODUCT_ID = "web-restriction-removal";
const MANIFESTS = ["manifest.json", "manifest.firefox.json"];

const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8");
const manifestAt = (manifestPath) => {
  const full = path.join(ROOT, manifestPath);
  return fs.existsSync(full) ? JSON.parse(fs.readFileSync(full, "utf8")) : null;
};
const allowsSupportHost = (hosts = []) =>
  hosts.some((host) => host.includes("support.kagayoi.com") || host === "<all_urls>" || host === "https://*/*");

describe("support canon check (kagayoi-support-sync --check)", () => {
  const assets = ["kagayoi-support-popup.js", "kagayoi-support-form.css", "kagayoi-support-popup.css",
    "kagayoi-support-footer.js", "kagayoi-support-footer.css"];
  const packageRoot = path.join(ROOT, "node_modules/@kagayoi/support-extension");
  const snapshot = (directory) => Object.fromEntries(fs.readdirSync(directory).map((name) => [name, fs.readFileSync(path.join(directory, name))]));
  const runs = {};
  let temporary;

  before(() => {
    temporary = fs.mkdtempSync(path.join(tmpdir(), "vuora-support-check-"));
    for (const kind of ["matching", "different", "missing"]) {
      const target = path.join(temporary, kind);
      const destination = path.join(target, "src/shared");
      fs.mkdirSync(destination, { recursive: true });
      for (const asset of assets) {
        if (kind === "missing" && asset === assets[0]) continue;
        fs.copyFileSync(path.join(packageRoot, "dist", asset), path.join(destination, asset));
      }
      if (kind === "different") fs.writeFileSync(path.join(destination, assets[0]), "fixture mismatch\n");
      const before = snapshot(destination);
      const result = spawnSync(process.execPath, ["--preserve-symlinks-main", path.join(packageRoot, "bin/kagayoi-support-sync.mjs"),
        "--check", "--target", target], { encoding: "utf8", cwd: ROOT });
      runs[kind] = { status: result.status, stderr: result.stderr, before, after: snapshot(destination) };
    }
  });
  after(() => {
    if (process.env.VUORA_TEST_KEEP_FIXTURES !== "1") fs.rmSync(temporary, { recursive: true });
  });

  it("a matching copy passes", () => {
    assert.equal(runs.matching.status, 0, runs.matching.stderr);
  });

  for (const kind of ["different", "missing"]) {
    it(`a ${kind} copy fails`, () => {
      assert.equal(runs[kind].status, 1, runs[kind].stderr);
    });

    it(`a ${kind} copy is reported by file name`, () => {
      assert.match(runs[kind].stderr, /kagayoi-support-popup\.js/);
    });
  }

  for (const kind of ["matching", "different", "missing"]) {
    it(`a ${kind} copy is neither repaired nor added to`, () => {
      assert.deepStrictEqual(runs[kind].after, runs[kind].before);
    });
  }
});

describe("support canon check ordering in CI", () => {
  const scripts = JSON.parse(read("package.json")).scripts;
  const checkOnly = (run, chain = []) => {
    for (const command of run.split(/&&|\r?\n/)) {
      if (/(?:sync:support|kagayoi-support-sync)\b/.test(command)) {
        assert.match(command, /--check(?:\s|$)/, `CIから書込同期を呼ばない: ${chain.join(" -> ")}`);
      }
      const call = command.match(/\bbun(?:\s+--bun)?\s+run\s+([\w:-]+)(.*)$/);
      if (call && scripts[call[1]]) {
        assert.ok(!chain.includes(call[1]), "script呼出しが循環しない");
        checkOnly(scripts[call[1]] + call[2], [...chain, call[1]]);
      }
    }
  };
  const dependency = globalThis.Bun.YAML.parse(read(".github/workflows/dependency-validation.yml"));
  const publish = globalThis.Bun.YAML.parse(read(".github/workflows/publish.yml"));
  const validateJob = (name, job) => {
    assert.ok(job, name);
    const runs = job.steps.map((step) => step.run ?? "");
    const checks = runs.map((run, index) => /bun --bun run sync:support --check\s*$/.test(run) ? index : -1).filter((index) => index >= 0);
    assert.equal(checks.length, 1, `${name}: checkoutごとに正本checkを1回行う`);
    const checkIndex = checks[0];
    for (const [index, run] of runs.entries()) {
      checkOnly(run);
      if (index < checkIndex) assert.doesNotMatch(run, /(?:sync:support|kagayoi-support-sync)\b/);
      if (/bun --bun run (?:test|lint|build(?::[\w-]+)?|generate-icons|generate-screenshots)(?:\s|$)|copy-package-files|verify-release-artifact/.test(run)) {
        assert.ok(index > checkIndex, `${name}: 製品検証・梱包の前に正本check`);
      }
    }
  };

  for (const [name, job] of [["dependency", dependency.jobs.validate], ["package", publish.jobs.package],
    ["firefox", publish.jobs["publish-firefox"]]]) {
    it(`the ${name} job checks the canon once, before product verification and packaging`, () => {
      assert.doesNotThrow(() => validateJob(name, job));
    });
  }

  it("a job that builds before the canon check is rejected", () => {
    const reordered = structuredClone(dependency.jobs.validate);
    reordered.steps.unshift({ run: "bun --bun run build:assets" });
    assert.throws(() => validateJob("reordered", reordered), /製品検証・梱包の前に正本check/);
  });
});

describe("popup.html support footer", () => {
  const html = read(SETTINGS_HTML);
  const embedded = [
    ["declares the product id", new RegExp(`<kagayoi-support-footer[^>]+product-id="${PRODUCT_ID}"`)],
    ["declares the Firefox data consent", /<kagayoi-support-footer\b[^>]*\bfirefox-data-consent\b[^>]*>/],
    ["loads the popup part as a module", /<script type="module" src="[^"]*shared\/kagayoi-support-popup\.js"><\/script>/],
    ["loads the footer part as a module", /<script type="module" src="[^"]*shared\/kagayoi-support-footer\.js"><\/script>/],
  ];

  for (const [name, pattern] of embedded) {
    it(name, () => {
      assert.match(html, pattern);
    });
  }

  it("defines <kagayoi-contact-popup> before the footer that refers to it", () => {
    assert.ok(html.indexOf("kagayoi-support-popup.js") < html.indexOf("kagayoi-support-footer.js"));
  });
});

describe("bundled support parts", () => {
  const popupJs = read("src/shared/kagayoi-support-popup.js");
  const footerJs = read("src/shared/kagayoi-support-footer.js");
  const contract = [
    ["popup: default API base", popupJs, /const DEFAULT_API_BASE = "https:\/\/support\.kagayoi\.com"/],
    ["popup: API timeout constant", popupJs, /const API_TIMEOUT_MS = 15_000/],
    ["popup: API timeout is applied", popupJs, /signal: AbortSignal\.timeout\(API_TIMEOUT_MS\)/],
    ["popup: Firefox optional data permission", popupJs, /const FIREFOX_OPTIONAL_CONTACT_DATA_PERMISSIONS = \["personalCommunications"\]/],
    ["popup: extension channel", popupJs, /this\.form\.setAttribute\("channel", "extension"\)/],
    ["popup: local storage", popupJs, /this\.form\.setAttribute\("storage", "local"\)/],
    ["popup: element definition", popupJs, /customElements\.define\("kagayoi-contact-popup", KagayoiContactPopup\)/],
    ["footer: element definition", footerJs, /customElements\.define\("kagayoi-support-footer", KagayoiSupportFooter\)/],
    ["footer: store link", footerJs, /chromewebstore\.google\.com\/detail\//],
  ];

  for (const [name, source, pattern] of contract) {
    it(name, () => {
      assert.match(source, pattern);
    });
  }

  for (const [name, source] of [["popup", popupJs], ["footer", footerJs]]) {
    it(`${name}: does not use innerHTML`, () => {
      assert.doesNotMatch(source, /\.innerHTML\b/);
    });
  }
});

describe("manifests", () => {
  for (const manifestPath of MANIFESTS) {
    const manifest = manifestAt(manifestPath);
    const gecko = manifest?.browser_specific_settings?.gecko;
    const declared = gecko?.data_collection_permissions?.required ?? [];
    const optional = gecko?.data_collection_permissions?.optional ?? [];

    describe(manifestPath, () => {
      it("allows the support host", () => {
        assert.equal(allowsSupportHost(manifest.host_permissions), true);
      });

      if (manifestPath === "manifest.firefox.json") {
        it("has browser_specific_settings.gecko", () => {
          assert.notEqual(gecko, undefined);
        });
      }

      // 問い合わせフォームはメールアドレス（personallyIdentifyingInfo）と確認コード（authenticationInfo）を送る。
      // 利用者が自分で入力した値も申告対象で、"none" は他の値と併記できない。
      // gecko 設定を持たない manifest（Chrome 版）では申告の検査を行わない。
      if (gecko) {
        for (const category of ["personallyIdentifyingInfo", "authenticationInfo"]) {
          it(`declares ${category} as collected data`, () => {
            assert.equal(declared.includes(category), true);
          });
        }

        it("declares personalCommunications as optional data", () => {
          assert.equal(optional.includes("personalCommunications"), true);
        });

        it("does not combine \"none\" with other declarations", () => {
          assert.equal(declared.includes("none"), false);
        });
      }
    });
  }
});
