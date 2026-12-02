"use strict";

/**
 * popup.js の関数宣言を名前で取り出し、偽の依存を与えた vm コンテキストで評価する共有ヘルパー。
 *
 * popup.js は DOM と chrome に結び付いた1枚のスクリプトで、関数が export されない。
 * 実ブラウザを使わずに分岐を確かめるため、acorn で関数宣言の範囲を特定して原文のまま切り出す
 * （正規表現や indexOf での切り出しは、関数の移動や文字列中の波括弧で壊れるため使わない）。
 * 関数が参照する自由変数（$要素・状態・他の関数）は globals で渡す。
 */
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const acorn = require("acorn");

const source = fs.readFileSync(path.join(__dirname, "../src/popup/popup.js"), "utf8");
const found = new Map();

const walk = (node) => {
  if (!node || typeof node.type !== "string") return;
  if (node.type === "FunctionDeclaration" && node.id) {
    if (!found.has(node.id.name)) found.set(node.id.name, []);
    found.get(node.id.name).push(source.slice(node.start, node.end));
  }
  for (const value of Object.values(node)) {
    if (Array.isArray(value)) value.forEach(walk);
    else if (value && typeof value === "object") walk(value);
  }
};
walk(acorn.parse(source, { ecmaVersion: "latest", sourceType: "script" }));

/** 指定した関数宣言だけを評価したコンテキストを返す。同名の宣言が複数あれば曖昧なので失敗させる。 */
const loadPopupFunctions = (names, globals = {}) => {
  const code = names.map((name) => {
    const list = found.get(name);
    if (!list || list.length !== 1) throw new Error(`popup.js の関数 ${name} が ${list ? list.length : 0} 件ある`);
    return list[0];
  });
  const context = vm.createContext({ console, ...globals });
  vm.runInContext(`"use strict";\n${code.join("\n")}`, context);
  return context;
};

module.exports = { loadPopupFunctions };
