"use strict";
// GHSA-gcqx-w48m-w2h4 の攻撃入力を、web-ext が実際に解決する依存へ渡す（依存パッチの維持を見る契約テスト）。
// 判定: 残す。web-ext が実際に解決する node_modules の版を使う検証で、より速い階層には移せない。
const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { createRequire } = require("node:module");
const { pathToFileURL } = require("node:url");
const webExtRequire = createRequire(require.resolve("web-ext"));
const addonsRequire = createRequire(webExtRequire.resolve("addons-linter"));
const eslintRequire = createRequire(addonsRequire.resolve("eslint"));
const cjs = addonsRequire.resolve("deepmerge");

const payload = () => JSON.parse('{"__proto__":{"admin":true},"normal":1}');
const importFile = (file) => import(pathToFileURL(file).href);

describe("deepmerge", () => {
  for (const [format, entry] of [["CJS", cjs], ["UMD", path.join(path.dirname(cjs), "umd.js")]]) {
    const merge = require(entry);

    describe(format, () => {
      describe("a target that owns __proto__", () => {
        const result = () => merge(payload(), {});

        it("keeps the prototype of the result", () => {
          assert.equal(Object.getPrototypeOf(result()), Object.prototype);
        });

        it("does not pollute the result with the copied admin flag", () => {
          assert.equal(result().admin, undefined);
        });

        it("keeps ordinary keys", () => {
          assert.equal(result().normal, 1);
        });

        it("copies __proto__ as an own data property", () => {
          assert.equal(Object.hasOwn(result(), "__proto__"), true);
        });

        it("keeps the copied value inside that own property", () => {
          assert.equal(result().__proto__.admin, true);
        });
      });

      describe("a null-prototype target merged with a hostile source", () => {
        const result = () => merge(Object.create(null), payload());

        it("keeps the prototype of the result", () => {
          assert.equal(Object.getPrototypeOf(result()), Object.prototype);
        });

        it("does not pollute the result with the admin flag", () => {
          assert.equal(result().admin, undefined);
        });

        it("copies __proto__ as an own data property", () => {
          assert.equal(Object.hasOwn(result(), "__proto__"), true);
        });
      });

      describe("nested merge", () => {
        const result = () => merge({ config: payload() }, { config: { enabled: true } });

        it("keeps the prototype of the nested result", () => {
          assert.equal(Object.getPrototypeOf(result().config), Object.prototype);
        });

        it("does not pollute the nested result", () => {
          assert.equal(result().config.admin, undefined);
        });

        it("merges the nested source", () => {
          assert.equal(result().config.enabled, true);
        });
      });

      describe("clone: false", () => {
        const target = payload();
        const unCloned = merge(target, {}, { clone: false });

        it("keeps the prototype of the result", () => {
          assert.equal(Object.getPrototypeOf(unCloned), Object.prototype);
        });

        it("does not pollute the result", () => {
          assert.equal(unCloned.admin, undefined);
        });

        it("returns the same __proto__ value as the target", () => {
          assert.equal(unCloned.__proto__, target.__proto__);
        });

        it("does not pollute Object.prototype", () => {
          assert.equal({}.admin, undefined);
        });
      });

      describe("ordinary merging", () => {
        const first = () => ({ nested: { a: 1 }, values: [{ a: 1 }] });
        const second = () => ({ nested: { b: 2 }, values: [{ b: 2 }] });

        it("merges nested objects and concatenates arrays", () => {
          assert.deepStrictEqual(merge(first(), second()), { nested: { a: 1, b: 2 }, values: [{ a: 1 }, { b: 2 }] });
        });

        it("clones array elements", () => {
          const input = first();
          assert.notEqual(merge(input, second()).values[0], input.values[0]);
        });

        it("leaves the first argument untouched", () => {
          const input = first();
          merge(input, second());
          assert.deepStrictEqual(input, first());
        });
      });

      describe("symbols and own data properties", () => {
        const symbol = Symbol("metadata");
        const result = () => merge({ [symbol]: { a: 1 }, count: 1 }, { count: 2 });

        it("keeps symbol keys", () => {
          assert.deepStrictEqual(result()[symbol], { a: 1 });
        });

        it("keeps the descriptor of an overwritten own property writable", () => {
          assert.deepStrictEqual(Object.getOwnPropertyDescriptor(result(), "count"), {
            value: 2, enumerable: true, configurable: true, writable: true,
          });
        });

        it("lets the result be assigned afterwards", () => {
          const merged = result();
          merged.count = 3;
          assert.equal(merged.count, 3);
        });
      });

      describe("options", () => {
        it("customMerge decides how a key merges", () => {
          const custom = merge({ counts: { value: 1 } }, { counts: { value: 2 } }, {
            customMerge: (key) => key === "counts" ? (a, b) => ({ total: a.value + b.value }) : undefined,
          });
          assert.deepStrictEqual(custom, { counts: { total: 3 } });
        });

        it("merge.all folds a list from left to right", () => {
          assert.deepStrictEqual(merge.all([{ a: 1 }, { b: 2 }, { a: 3 }]), { a: 3, b: 2 });
        });

        it("clone: false keeps source values by reference", () => {
          const value = { a: 1 };
          assert.equal(merge({}, { value }, { clone: false }).value, value);
        });
      });

      describe("inherited properties", () => {
        const target = Object.create({ inherited: 1 });
        target.own = 2;
        const result = merge(target, { inherited: 3, constructor: { prototype: { admin: true } } });

        it("keeps the existing filter on inherited keys", () => {
          assert.deepStrictEqual(result, { own: 2 });
        });

        it("does not pollute Object.prototype through constructor.prototype", () => {
          assert.equal({}.admin, undefined);
        });
      });
    });
  }
});

describe("web-ext multimatch (minimatch 11)", () => {
  const multimatchOf = async () => (await importFile(webExtRequire.resolve("multimatch"))).default;

  it("includes, excludes and handles dotfiles", async () => {
    const multimatch = await multimatchOf();
    assert.deepStrictEqual(multimatch(["a.js", "b.js", "b.txt", ".hidden.js"], ["*.js", "!b*"], { dot: true }), ["a.js", ".hidden.js"]);
  });

  it("matches a globstar path", async () => {
    const multimatch = await multimatchOf();
    assert.deepStrictEqual(multimatch(["src/a.js", "src/a.css"], ["src/**/*.js"]), ["src/a.js"]);
  });
});

describe("addons-linter ESLint config (minimatch 11)", () => {
  const eslintrcEntry = eslintRequire.resolve("@eslint/eslintrc");
  const configArrayEntry = eslintRequire.resolve("@eslint/config-array");
  const at = (file) => path.join(process.cwd(), file);

  for (const [format, load] of [
    ["CJS", async () => eslintRequire("@eslint/eslintrc").Legacy],
    ["ESM", async () => (await importFile(path.resolve(path.dirname(eslintrcEntry), "../lib/index.js"))).Legacy],
  ]) {
    describe(`@eslint/eslintrc ${format}`, () => {
      const extract = async (file) => {
        const api = await load();
        const configs = new api.ConfigArrayFactory().create({ overrides: [{
          files: ["**/*.js"], excludedFiles: ["**/excluded.js"], rules: { semi: "error" },
        }] }, { basePath: process.cwd() });
        return configs.extractConfig(at(file)).rules.semi;
      };

      it("applies the rule to an included file", async () => {
        assert.equal((await extract("src/included.js"))[0], "error");
      });

      it("skips an excluded file", async () => {
        assert.equal(await extract("src/excluded.js"), undefined);
      });

      it("skips a file that matches no pattern", async () => {
        assert.equal(await extract("src/other.css"), undefined);
      });
    });
  }

  for (const [format, load] of [
    ["CJS", async () => eslintRequire("@eslint/config-array")],
    ["ESM", async () => importFile(path.resolve(path.dirname(configArrayEntry), "../esm/index.js"))],
  ]) {
    describe(`@eslint/config-array ${format}`, () => {
      const configFor = async (file) => {
        const { ConfigArray } = await load();
        const configs = new ConfigArray([{ files: ["**/*.js"], ignores: ["**/excluded.js"], value: 42 }], {
          basePath: process.cwd(), schema: { value: { merge: "replace", validate: "number" } },
        });
        await configs.normalize();
        return configs.getConfig(at(file));
      };

      it("returns the config of an included file", async () => {
        assert.equal((await configFor("src/included.js")).value, 42);
      });

      it("returns no config for an ignored file", async () => {
        assert.equal(await configFor("src/excluded.js"), undefined);
      });

      it("returns no config for a file that matches no pattern", async () => {
        assert.equal(await configFor("src/other.css"), undefined);
      });
    });
  }
});

describe("web-ext FileFilter on real OS paths", () => {
  const WANTED = ["manifest.json", "src/content.js", "ignore-me/keep.js"];
  const DROPPED = [".git/config", ".env", "node_modules/foo/index.js", "archive.xpi", "archive.zip", "web-ext-artifacts/output.js", "ignore-me/drop.js"];

  for (const suffix of ["normal-source", "source [beta]"]) {
    describe(suffix, () => {
      const wanted = async (files) => {
        const { FileFilter } = await importFile(path.join(path.dirname(require.resolve("web-ext")), "lib/util/file-filter.js"));
        const sourceDir = path.join(process.cwd(), suffix);
        const filter = new FileFilter({ sourceDir, artifactsDir: path.join(sourceDir, "web-ext-artifacts"),
          ignoreFiles: ["ignore-me/**", "!ignore-me/keep.js"],
        });
        return files.map((file) => filter.wantFile(path.join(sourceDir, file)));
      };

      it("keeps the manifest, sources and a re-included file", async () => {
        assert.deepStrictEqual(await wanted(WANTED), WANTED.map(() => true));
      });

      it("drops secrets, dependencies, archives, artifacts and ignored files", async () => {
        assert.deepStrictEqual(await wanted(DROPPED), DROPPED.map(() => false));
      });
    });
  }
});
