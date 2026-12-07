// 手動バックアップの許可リスト。認証、キャッシュ、同期制御情報は含めない。
(() => {
  "use strict";
  const K = StorageKeys;
  const object = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
  const fail = () => { throw new Error("invalid-settings-file"); };
  const rules = new Map();
  const add = (key, fallback, validate, normalize = (v) => v) => rules.set(key, { fallback, validate, normalize });
  const booleanKeys = SettingsSchema.map((s) => s.storageKey).filter((k) => k.endsWith("Enabled"));
  booleanKeys.push(K.VOLUME_BOOSTER_ENABLED, K.VOLUME_BOOSTER_ANTI_CLIP_ENABLED,
    K.VOLUME_BOOSTER_NIGHT_MODE_ENABLED, K.VOLUME_BOOSTER_BASS_CUT_ENABLED,
    K.VOLUME_BOOSTER_MUTED_ENABLED, K.VOLUME_BOOSTER_EQ_ENABLED);
  for (const key of booleanKeys) add(key, false, (v) => typeof v === "boolean");
  for (const [key, spec] of [[K.SEARCH_FIXER_FEATURES, SearchFixer],
    [K.INSTAGRAM_CLEANER_FEATURES, InstagramCleaner], [K.TIKTOK_CLEANER_FEATURES, TikTokCleaner],
    [K.X_CLEANER_FEATURES, XCleaner], [K.WIKIPEDIA_FEATURES, WikipediaReader]]) {
    add(key, spec.DEFAULT_FEATURES, (v) => object(v) && Object.entries(v).every(([k, x]) =>
      // 廃止済みの接続モニターを含む旧バックアップも読み込み、正規化時にその項目だけ落とす。
      (Object.hasOwn(spec.DEFAULT_FEATURES, k) || (key === K.SEARCH_FIXER_FEATURES && k === "connectionMonitor")) &&
      typeof x === "boolean"), (v) => spec.mergeFeatures(v));
  }
  add(K.WIKIPEDIA_APPEARANCE, WikipediaReader.DEFAULT_APPEARANCE,
    WikipediaReader.isValidAppearance, WikipediaReader.normalizeAppearance);
  const number = (key, fallback, normalize) => add(key, fallback,
    (v) => typeof v === "number" && Number.isFinite(v) && normalize(v) === v);
  number(K.SEARCH_FIXER_GRID_ITEMS, 0, SearchFixer.clampGridItems);
  number(K.VOLUME_BOOSTER_LAST_GAIN, VolumeBooster.DEFAULT, VolumeBooster.clampValue);
  number(K.VOLUME_BOOSTER_EQ_PREAMP, 0, VolumeBooster.clampEqPreamp);
  number(K.VIDEO_GAMMA_VALUE, VideoGamma.DEFAULT, VideoGamma.clampValue);
  number(K.LOUPE_ZOOM, Loupe.DEFAULT_ZOOM, Loupe.validateZoom);
  number(K.LOUPE_SIZE, Loupe.SIZE_DEFAULT, Loupe.clampSize);
  const choice = (key, fallback, normalize) => add(key, fallback,
    (v) => typeof v === "string" && normalize(v) === v);
  choice(K.VIDEO_FILL_MODE, VideoFill.DEFAULT_MODE, VideoFill.normalizeMode);
  choice(K.VIDEO_FILL_TARGET, VideoFill.DEFAULT_TARGET, VideoFill.normalizeTarget);
  choice(K.VOLUME_BOOSTER_EQ_PRESET, "flat", VolumeBooster.normalizeEqPreset);
  choice(K.COLOR_PICKER_DEFAULT_FORMAT, ColorPicker.DEFAULT_FORMAT, ColorPicker.normalizeFormat);
  choice(K.POPUP_LAST_TAB, PopupTabs.TUNE, PopupTabs.normalize);
  add(K.COLOR_PICKER_HEX_HASH, true, (v) => typeof v === "boolean");
  add(K.VOLUME_BOOSTER_EQ_GAINS, VolumeBooster.clampEqGains([]), (v) =>
    Array.isArray(v) && v.length === VolumeBooster.EQ_BANDS.length && v.every((x) =>
      typeof x === "number" && Number.isFinite(x) && VolumeBooster.clampEqGain(x) === x));
  add(K.SEARCH_FIXER_BLOCKED_CHANNELS, [], (v) => Array.isArray(v) && v.every((x) =>
    object(x) && typeof x.key === "string" && typeof x.name === "string" &&
    SearchFixer.normalizeBlockedChannels([x]).length === 1), SearchFixer.normalizeBlockedChannels);
  add(K.COLOR_PICKER_HISTORY, [], (v) => Array.isArray(v) && v.length <= ColorPicker.HISTORY_LIMIT &&
    v.every((x) => object(x) && typeof x.hex === "string" && ColorPicker.normalizeHex(x.hex) !== null &&
      Number.isFinite(x.ts) && x.ts >= 0), (v) => v.map(({ hex, ts }) => ({ hex: ColorPicker.normalizeHex(hex), ts })));
  add(K.POPUP_LAST_SUBTAB, {}, (v) => object(v) && Object.entries(v).every(([k, x]) =>
    PopupTabs.isValid(k) && typeof x === "string" && x.length > 0 && x.length <= 100), PopupTabs.normalizeSubTabs);

  const sameShapeAndValues = (value, normalized) => {
    if (Array.isArray(normalized)) return Array.isArray(value) && value.length === normalized.length && value.every((item, i) => sameShapeAndValues(item, normalized[i]));
    if (object(normalized)) return object(value) && Object.keys(value).length === Object.keys(normalized).length && Object.entries(normalized).every(([key, item]) => Object.hasOwn(value, key) && sameShapeAndValues(value[key], item));
    return value === normalized;
  };
  // NG ワードは丸めて取り込まない。正規化で変わる値（上限超え・空行・重複など）は拒否する。
  add(K.SEARCH_FIXER_NG_WORDS, [], (v) =>
    Array.isArray(v) && sameShapeAndValues(v, SearchFixer.normalizeNgWords(v)), SearchFixer.normalizeNgWords);
  add(K.YOUTUBE_PLAYER_SETTINGS, SearchFixer.PLAYER_CONTROLS.DEFAULT_SETTINGS, (v) =>
    object(v) && sameShapeAndValues(v, SearchFixer.PLAYER_CONTROLS.normalizeSettings(v)),
    SearchFixer.PLAYER_CONTROLS.normalizeSettings);

  const MAX_BYTES = 5 * 1024 * 1024;
  function parse(text) {
    if (typeof text !== "string" || new TextEncoder().encode(text).length > MAX_BYTES) return fail();
    const data = JSON.parse(text);
    if (!object(data) || data.format !== "vuora-settings" || data.version !== 1 ||
        !object(data.settings) || Object.keys(data.settings).length === 0) return fail();
    const record = {};
    for (const [key, value] of Object.entries(data.settings)) {
      const rule = rules.get(key);
      if (!rule || !rule.validate(value)) return fail();
      record[key] = rule.normalize(value);
    }
    return record;
  }
  /**
   * parse が失敗した本文の失敗理由を種類で返す（検証そのものは parse が行い、ここは文言の出し分け専用）。
   * "json" = JSON として読めない / "version" = Vuora の設定ファイルだが版が違う / "invalid" = それ以外。
   */
  function diagnose(text) {
    let data;
    try { data = JSON.parse(text); } catch { return "json"; }
    if (!object(data) || data.format !== "vuora-settings") return "invalid";
    return data.version !== 1 ? "version" : "invalid";
  }
  /**
   * parse 済みの設定から、上書きされる内容の要約を作る（確認画面用）。表示名は呼び出し側が決める。
   * 機能群は有効数 / 全数、ブロック済みチャンネル・NG ワード・色の履歴は件数。含まれない項目は出さない。
   */
  function summarize(record) {
    const items = [];
    const groups = [["youtube", K.SEARCH_FIXER_FEATURES], ["x", K.X_CLEANER_FEATURES],
      ["instagram", K.INSTAGRAM_CLEANER_FEATURES], ["tiktok", K.TIKTOK_CLEANER_FEATURES],
      ["wikipedia", K.WIKIPEDIA_FEATURES]];
    for (const [id, key] of groups) {
      if (!object(record[key])) continue;
      const flags = Object.values(record[key]);
      items.push({ id, on: flags.filter(Boolean).length, total: flags.length });
    }
    // Amazon は 1 つのオブジェクトではなく 3 つの独立した *_ENABLED なので、有効数 / 全数へ数え直す。
    const amazonKeys = [K.AMAZON_DELIVERY_TOTAL_ENABLED, K.AMAZON_RANKING_JUMP_ENABLED, K.AMAZON_MERCHANT_INFO_ENABLED];
    const amazonPresent = amazonKeys.filter((key) => Object.hasOwn(record, key));
    if (amazonPresent.length > 0) {
      items.push({ id: "amazon", on: amazonPresent.filter((key) => record[key] === true).length, total: amazonPresent.length });
    }
    const tuneKeys = [K.VOLUME_BOOSTER_ENABLED, K.VOLUME_BOOSTER_LAST_GAIN, K.VIDEO_GAMMA_VALUE, K.LOUPE_ZOOM, K.VIDEO_FILL_MODE];
    if (tuneKeys.some((key) => Object.hasOwn(record, key))) items.push({ id: "tune" });
    const eqKeys = [K.VOLUME_BOOSTER_EQ_ENABLED, K.VOLUME_BOOSTER_EQ_GAINS, K.VOLUME_BOOSTER_EQ_PRESET, K.VOLUME_BOOSTER_EQ_PREAMP];
    if (eqKeys.some((key) => Object.hasOwn(record, key))) items.push({ id: "eq" });
    if (Array.isArray(record[K.SEARCH_FIXER_BLOCKED_CHANNELS])) items.push({ id: "blocked", count: record[K.SEARCH_FIXER_BLOCKED_CHANNELS].length });
    if (Array.isArray(record[K.SEARCH_FIXER_NG_WORDS])) items.push({ id: "ngWords", count: record[K.SEARCH_FIXER_NG_WORDS].length });
    if (Array.isArray(record[K.COLOR_PICKER_HISTORY])) items.push({ id: "history", count: record[K.COLOR_PICKER_HISTORY].length });
    return items;
  }
  function stringify(stored, extensionVersion) {
    const settings = {};
    for (const [key, rule] of rules) {
      const value = Object.hasOwn(stored, key) ? stored[key] : rule.fallback;
      if (!rule.validate(value)) return fail();
      settings[key] = rule.normalize(value);
    }
    const text = JSON.stringify({ format: "vuora-settings", version: 1,
      extensionVersion, exportedAt: new Date().toISOString(), settings }, null, 2);
    parse(text);
    return text;
  }
  globalThis.SettingsBackup = Object.freeze({ keys: Object.freeze([...rules.keys()]), MAX_BYTES, parse, diagnose, summarize, stringify });
})();
