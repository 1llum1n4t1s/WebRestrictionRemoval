// seedChromeProfile: Chrome を起動せず、一時フォルダーに書かれる Local State / Preferences だけを確かめる。
import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { seedChromeProfile } from "./chrome-profile-seed.mjs";

describe("seedChromeProfile", () => {
  let root;
  let count = 0;
  before(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), "seed-test-")); });
  after(() => { fs.rmSync(root, { recursive: true, force: true }); });

  const nextDir = () => path.join(root, `profile-${count++}`);
  const readJson = (...parts) => JSON.parse(fs.readFileSync(path.join(...parts), "utf8"));

  it("a new profile directory gets the blank-password check marked as done", () => {
    const dir = nextDir();
    seedChromeProfile(dir);
    assert.deepStrictEqual(readJson(dir, "Local State"), {
      password_manager: { os_password_blank: false, os_password_last_changed: "9223372036854775000" },
    });
  });

  it("a new profile directory gets the password manager turned off", () => {
    const dir = nextDir();
    seedChromeProfile(dir);
    assert.deepStrictEqual(readJson(dir, "Default", "Preferences"), {
      profile: { password_manager_enabled: false },
      credentials_enable_service: false,
    });
  });

  it("existing keys beside the seeded ones are kept", () => {
    const dir = nextDir();
    fs.mkdirSync(path.join(dir, "Default"), { recursive: true });
    fs.writeFileSync(path.join(dir, "Default", "Preferences"), JSON.stringify({ profile: { name: "kept", password_manager_enabled: true }, other: 1 }));
    seedChromeProfile(dir);
    assert.deepStrictEqual(readJson(dir, "Default", "Preferences"), {
      profile: { name: "kept", password_manager_enabled: false },
      other: 1,
      credentials_enable_service: false,
    });
  });

  it("an unreadable Local State is replaced by the seed", () => {
    const dir = nextDir();
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "Local State"), "{not json");
    seedChromeProfile(dir);
    assert.equal(readJson(dir, "Local State").password_manager.os_password_blank, false);
  });

  it("a scalar seed value replaces an existing object", () => {
    const dir = nextDir();
    fs.mkdirSync(path.join(dir, "Default"), { recursive: true });
    fs.writeFileSync(path.join(dir, "Default", "Preferences"), JSON.stringify({ credentials_enable_service: { odd: true } }));
    seedChromeProfile(dir);
    assert.equal(readJson(dir, "Default", "Preferences").credentials_enable_service, false);
  });
});
