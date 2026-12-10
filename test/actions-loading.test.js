"use strict";
// 分割定義（actions-core / video / loupe / volume / actions と audio-pipeline）の読み込み順・依存閉包・再評価時の参照同一性。
// manifest・HTML・background の記述と vm での評価が噛み合うことを見る drift 検知（契約テスト）。
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const root = path.join(__dirname, "..");
const localizer = "src/shared/ui-localizer.js";
const core = "src/lib/actions-core.js";
const all = [core, "src/lib/actions-video.js", "src/lib/actions-loupe.js", "src/lib/actions-volume.js", "src/lib/actions.js"];
const read = (file) => fs.readFileSync(path.join(root, file), "utf8");
const create = () => vm.createContext({ URL });
const load = (context, files) => {
  for (const file of files) vm.runInContext(read(file), context, { filename: file });
};
const exposed = (context) => Object.fromEntries(Object.entries(context).filter(([key]) => !key.startsWith("__") && key !== "URL"));
const definitions = (entry) => entry.js.filter((file) => all.includes(file) || file === "src/lib/audio-pipeline.js");
const independentScripts = new Set([
  "src/content/early-framework.js",
  "src/content/youtube-early.js",
  "src/content/instagram-early.js",
  "src/content/tiktok-early.js",
  "src/content/x-early.js",
  "src/content/youtube-player-controls-main.js",
  "src/content/youtube-playlist-reverse-main.js",
  "src/content/youtube-guide-subs-main.js",
]);
const dependentEntries = (manifest) => manifest.content_scripts.filter((entry) =>
  !entry.js.every((file) => independentScripts.has(file)));
const volumeConsumer = "src/content/volume-booster-mes.js";

const expectedDefinitions = (entry) => {
  if (entry.js.includes("src/content/video-gamma.js")) return [core, "src/lib/actions-video.js"];
  if (entry.js.includes("src/content/loupe.js")) return [core, "src/lib/actions-loupe.js"];
  if (entry.js.includes(volumeConsumer)) return [core, "src/lib/actions-volume.js", "src/lib/audio-pipeline.js"];
  return [core, "src/lib/actions.js"];
};
const expectedGlobals = (entry) => {
  if (entry.js.includes("src/content/video-gamma.js")) return ["VideoGamma", "VideoFill", "VideoRotate"];
  if (entry.js.includes("src/content/loupe.js")) return ["Loupe"];
  return ["VolumeBooster", "AudioPipeline"];
};

/** 注入エントリ 1 つの検査を [名前, 検査] の一覧にする。正常な manifest は it に、壊した manifest は throws の検証に使う。 */
const entryChecks = (entry) => {
  const files = definitions(entry);
  const expectedFiles = expectedDefinitions(entry);
  const checks = [
    ["has the definitions in dependency order", () => assert.deepEqual(files, expectedFiles, "必要な定義群が依存順に存在する")],
    ["puts the definitions before the consumer at the head of the array", () => assert.deepEqual(entry.js.slice(1, files.length + 1), files, "定義群は consumer より先に配列先頭へ置く")],
    ["starts with ui-localizer.js", () => assert.equal(entry.js[0], localizer, "ui-localizer.js は content script の先頭（Localizer が getMessage を差し替えてから他を評価する）")],
  ];
  if (entry.js.includes(volumeConsumer)) {
    checks.push(
      ["the Firefox volume consumer runs on every http(s) page", () => assert.deepEqual(entry.matches, ["http://*/*", "https://*/*"])],
      ["the Firefox volume consumer runs in all frames", () => assert.equal(entry.all_frames, true)],
      ["the Firefox volume consumer runs at document_idle", () => assert.equal(entry.run_at, "document_idle")],
      ["the Firefox volume consumer is exactly localizer, definitions, consumer", () => assert.deepEqual(entry.js, [localizer, ...expectedFiles, volumeConsumer])],
    );
  }
  if (entry.matches.includes("http://*/*")) {
    checks.push(["evaluates only its own globals for every site", () => {
      const context = create();
      load(context, [localizer, ...files]);
      assert.deepEqual(Object.keys(exposed(context)).sort(), ["Actions", "ExtensionPaths", "Localizer", "SenderCheck", "StorageKeys", ...expectedGlobals(entry)].sort());
    }]);
    if (expectedGlobals(entry).includes("VolumeBooster")) {
      checks.push(["the volume settings keys include the master toggle", () => {
        const context = create();
        load(context, [localizer, ...files]);
        assert.equal(context.VolumeBooster.SETTINGS_KEYS.includes(context.StorageKeys.VOLUME_BOOSTER_ENABLED), true);
      }]);
    }
  } else {
    checks.push(["every schema item uses a known storage key", () => {
      const context = create();
      load(context, [localizer, ...files]);
      assert.ok(context.SettingsSchema.every((item) => Object.values(context.StorageKeys).includes(item.storageKey)));
    }]);
  }
  return checks;
};
const validateManifest = (manifest, firefox) => {
  const entries = dependentEntries(manifest);
  assert.equal(entries.filter((entry) => entry.js.includes(volumeConsumer)).length, firefox ? 1 : 0);
  for (const entry of entries) for (const [, check] of entryChecks(entry)) check();
};

describe("page and background load order", () => {
  const htmlFiles = (file) => [...read(file).matchAll(/<script src="\.\.\/lib\/(actions[^"/]*)"><\/script>/g)]
    .map((match) => `src/lib/${match[1]}`);
  const firefoxScripts = JSON.parse(read("manifest.firefox.json")).background.scripts;
  const firefox = firefoxScripts.filter((file) => all.includes(file));
  const chrome = [...read("src/background/background.js").matchAll(/"\/(src\/lib\/actions[^"/]*)"/g)].map((match) => match[1]);

  // ui-localizer.js は actions-core.js より前（popup は <head>、offscreen は先頭）で読み込む。
  for (const file of ["src/popup/popup.html", "src/offscreen/offscreen.html"]) {
    it(`${file} loads ui-localizer.js before actions-core.js`, () => {
      const html = read(file);
      assert.equal(html.indexOf("../shared/ui-localizer.js") >= 0 && html.indexOf("../shared/ui-localizer.js") < html.indexOf("../lib/actions-core.js"), true);
    });
  }

  it("the Firefox background.scripts start with ui-localizer.js", () => {
    assert.equal(firefoxScripts[0], localizer);
  });

  it("the Chrome background imports ui-localizer.js and actions-core.js first", () => {
    assert.match(read("src/background/background.js"), /importScripts\("\/src\/shared\/ui-localizer\.js", "\/src\/lib\/actions-core\.js"/);
  });

  for (const [name, files] of [["popup", htmlFiles("src/popup/popup.html")], ["Firefox background", firefox], ["Chrome background", chrome]]) {
    it(`the ${name} lists every definition in dependency order`, () => {
      assert.deepEqual(files, all);
    });

    it(`the ${name} definitions evaluate in that order`, () => {
      assert.doesNotThrow(() => load(create(), [localizer, ...files]));
    });
  }

  it("offscreen lists core, volume and actions in dependency order", () => {
    assert.deepEqual(htmlFiles("src/offscreen/offscreen.html"), [core, "src/lib/actions-volume.js", "src/lib/actions.js"]);
  });

  it("the offscreen definitions evaluate in that order", () => {
    assert.doesNotThrow(() => load(create(), [localizer, ...htmlFiles("src/offscreen/offscreen.html")]));
  });
});

describe("re-evaluating all definitions", () => {
  const first = create();
  load(first, [localizer, ...all]);
  const before = exposed(first);
  load(first, [localizer, ...all]);
  const second = create();
  load(second, [localizer, ...all]);

  it("the global object is the context itself", () => {
    assert.equal(vm.runInContext("globalThis === this", first), true);
  });

  it("keeps the identity of every public object", () => {
    assert.deepStrictEqual(Object.keys(before).filter((name) => first[name] !== before[name]), []);
  });

  it("shares no public object with another frame", () => {
    assert.deepStrictEqual(Object.keys(before).filter((name) => second[name] === before[name]), []);
  });
});

for (const manifest of ["manifest.json", "manifest.firefox.json"]) {
  describe(manifest, () => {
    const parsed = JSON.parse(read(manifest));
    const entries = dependentEntries(parsed);

    it(`has ${manifest === "manifest.firefox.json" ? "exactly one" : "no"} volume consumer entry`, () => {
      assert.equal(entries.filter((entry) => entry.js.includes(volumeConsumer)).length, manifest === "manifest.firefox.json" ? 1 : 0);
    });

    entries.forEach((entry, index) => {
      describe(`injection entry ${index} (${entry.js.at(-1)})`, () => {
        for (const [name, check] of entryChecks(entry)) it(name, check);
      });
    });

    it("keeps object identity whichever of a site-specific and an all-sites entry evaluates first", () => {
      const site = entries.filter((entry) => !entry.matches.includes("http://*/*"));
      const universal = entries.filter((entry) => entry.matches.includes("http://*/*"));
      const changed = [];
      for (const specific of site) for (const generic of universal) {
        for (const pair of [[specific, generic], [generic, specific]]) {
          const context = create();
          load(context, [localizer, ...definitions(pair[0])]);
          const before = exposed(context);
          load(context, [localizer, ...definitions(pair[1])]);
          load(context, [localizer, ...definitions(pair[0])]);
          for (const [name, value] of Object.entries(before)) if (context[name] !== value) changed.push(`${pair[0].js.at(-1)} -> ${pair[1].js.at(-1)}: ${name}`);
        }
      }
      assert.deepStrictEqual(changed, []);
    });
  });
}

describe("the validation rejects a broken Firefox manifest", () => {
  it("a volume entry without actions-core.js", () => {
    const manifest = JSON.parse(read("manifest.firefox.json"));
    const entry = manifest.content_scripts.find((candidate) => candidate.js.includes(volumeConsumer));
    entry.js = entry.js.filter((file) => file !== core);
    assert.throws(() => validateManifest(manifest, true), /必要な定義群/);
  });

  it("a volume entry that runs the consumer first", () => {
    const manifest = JSON.parse(read("manifest.firefox.json"));
    const entry = manifest.content_scripts.find((candidate) => candidate.js.includes(volumeConsumer));
    entry.js = [volumeConsumer, ...entry.js.filter((file) => file !== volumeConsumer)];
    assert.throws(() => validateManifest(manifest, true), /定義群は consumer より先/);
  });
});
