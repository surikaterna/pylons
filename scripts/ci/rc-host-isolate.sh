#!/bin/sh
set -eu

mount_scratch() {
  mount --bind "$scratch/tmp" /tmp/opencode
  test /tmp/opencode -ef "$scratch/tmp"
  fs=$(findmnt -n -o FSTYPE --mountpoint /tmp/opencode)
  case "$fs" in
    ''|tmpfs|ramfs) echo "Expected disk-backed scratch; got '$fs'" >&2; exit 1 ;;
  esac
  printf 'Private scratch bind: %s\n' "$fs"
}

loopback() {
  ip link set lo up
  links=$(ip -o link show)
  printf '%s\n' "$links"
  test "$(printf '%s\n' "$links" | cut -d: -f2)" = ' lo'
}

read_only_bind() {
  mount --bind "$1" "$1"
  mount -o remount,bind,ro "$1"
  options=$(findmnt -n -o VFS-OPTIONS --mountpoint "$1")
  case ",$options," in
    *,ro,*) printf 'Read-only bind: %s\n' "$1" ;;
    *) echo "Bind is not read-only: $1 ($options)" >&2; exit 1 ;;
  esac
}

offline_install() {
  read_only_bind "$BUN_INSTALL_CACHE_DIR"
  cd "$1"
  test "$(bun pm cache)" = "$BUN_INSTALL_CACHE_DIR"
  # The packed gates stage Bun's unpacked registry entries, not package indexes.
  for package in typescript@5.9.3 @biomejs/biome@2.4.13 playwright-core@1.63.0; do
    test -f "$BUN_INSTALL_CACHE_DIR/$package@@@1/package.json"
  done
  test ! -e node_modules
  bun install --frozen-lockfile --offline --ignore-scripts --backend=copy
  sha256sum --check "$2"
  tsc=$(bun node_modules/typescript/bin/tsc --version)
  biome=$(node_modules/.bin/biome --version)
  printf '%s\n%s\n' "$tsc" "$biome"
  test "$tsc" = 'Version 5.9.3'
  test "$biome" = 'Version: 2.4.13'
}

offline_loader() {
  cd "$scratch/consumer"
  test ! -e bun.lock
  test ! -e bun.lockb
  test ! -e node_modules
  # Only declare the real loader roots here; Bun must resolve both transitive packages.
  cat > package.json <<'MANIFEST'
{
  "private": true,
  "dependencies": {
    "@module-federation/runtime": "2.9.0",
    "@module-federation/sdk": "2.9.0"
  }
}
MANIFEST
  test "$(bun pm cache)" = "$BUN_INSTALL_CACHE_DIR"
  bun install --offline --ignore-scripts
  bun -e '
    import assert from "node:assert/strict";
    import { readdirSync } from "node:fs";
    const scope = "./node_modules/@module-federation";
    const expected = ["error-codes", "runtime", "runtime-core", "sdk"];
    assert.deepEqual(readdirSync(scope).sort(), expected);
    for (const name of expected) {
      const { name: installed, version } = require(`${scope}/${name}/package.json`);
      assert.equal(installed, `@module-federation/${name}`);
      assert.equal(version, "2.9.0");
    }
    console.log("Lockless offline loader cache preflight passed: four exact Module Federation 2.9.0 packages");
  '
}

size_gate() {
  read_only_bind "$BUN_INSTALL_CACHE_DIR"
  export PYLONS_SIZE_SCRATCH="$scratch/tmp"
  exec bun scripts/measure-size.ts "$@"
}

exact_release_gates() {
  release=$1
  read_only_bind "$release"
  bun scripts/ci/rc-release-artifacts.ts "$@"
  for verifier in verify-packages verify-core-package verify-source-package verify-loader-package; do
    bun "scripts/$verifier.ts" --release-tarballs "$release/tarballs" "$release/SHA256SUMS"
  done
  bun tests/quickstart/packed.ts --release-tarballs "$release/tarballs" "$release/SHA256SUMS"
}

inspector() {
  "$PYLONS_INSPECTOR_NODE" --inspect=127.0.0.1:0 --input-type=module -e '
    import assert from "node:assert/strict";
    import { url } from "node:inspector";
    const endpoint = new URL(url());
    assert.equal(endpoint.hostname, "127.0.0.1");
    const socket = new WebSocket(endpoint);
    try {
      const result = await new Promise((resolve, reject) => {
        AbortSignal.timeout(3000).addEventListener("abort", () => reject(new Error("Inspector reply timed out")), { once: true });
        socket.addEventListener("error", reject, { once: true });
        socket.addEventListener("message", event => resolve(event.data), { once: true });
        socket.addEventListener("open", () => socket.send(JSON.stringify({
          id: 1, method: "Runtime.evaluate", params: { expression: "1 + 1" },
        })), { once: true });
      });
      assert.equal(JSON.parse(result).result.result.value, 2);
      console.log("Pinned Node inspector answered on isolated loopback");
    } finally {
      socket.close();
    }
  '
}

browser() {
  cd "$1"
  bun -e '
    import assert from "node:assert/strict";
    import { chromium } from "playwright-core";
    assert.equal(require("playwright-core/package.json").version, "1.63.0");
    const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("pylons-host-probe") });
    try {
      const browser = await chromium.launch({ executablePath: "/usr/bin/chromium", headless: true, timeout: Number(process.argv[1]) });
      try {
        const page = await browser.newPage();
        const response = await page.goto(server.url.href, { timeout: 5000 });
        assert.equal(response?.status(), 200);
        assert.equal(await page.locator("body").innerText({ timeout: 5000 }), "pylons-host-probe");
        console.log(`Playwright 1.63.0 loaded isolated loopback using Chromium ${browser.version()}`);
      } finally {
        await browser.close();
      }
    } finally {
      server.stop(true);
    }
  ' "$2"
}

scratch=$1
mode=$2
shift 2
set -x
test "$$" -eq 1
test /proc/1/ns/pid -ef /proc/self/ns/pid
mount_scratch
loopback
case "$mode" in
  baseline) ;;
  nested-network) unshare -Urn sh -ec 'ip link set lo up; test "$(ip -o link show | wc -l)" -eq 1' ;;
  nested-pid) unshare -Ur --pid --fork --kill-child --mount-proc sh -ec 'test "$$" -eq 1' ;;
  offline) offline_install "$@" ;;
  offline-loader) offline_loader ;;
  inspector) inspector ;;
  browser) browser "$1" 15000 ;;
  probe-browser) browser "$1" 45000 ;;
  size) size_gate "$@" ;;
  exact-release) exact_release_gates "$@" ;;
  *) exit 2 ;;
esac
