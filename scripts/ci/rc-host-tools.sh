#!/bin/sh
set -eu

fetch() {
  curl -q --fail --silent --show-error --location --proto '=https' --proto-redir '=https' \
    --connect-timeout 15 --max-time 120 --retry "$retries" --output "$2" "$1"
  printf '%s  %s\n' "$3" "$2" | sha256sum --check
}

download_bun() {
  # Digest from the Bun release's SHASUMS256.txt and GitHub asset metadata.
  fetch https://github.com/oven-sh/bun/releases/download/bun-v1.4.2/bun-linux-x64.zip \
    bun-linux-x64.zip 36368faef7527875d5ffa52e53cd48021741f2a83eb6208a8dd64068d422a913
}

check_bun() {
  revision=$(bin/bun --revision)
  printf 'Bun revision: %s\n' "$revision"
  test "$revision" = 1.4.2+744846f84
  test "$(bin/bun --version)" = 1.4.2
}

download_node() {
  # Digest from https://nodejs.org/dist/v26.13.0/SHASUMS256.txt.
  fetch https://nodejs.org/dist/v26.13.0/node-v26.13.0-linux-x64.tar.xz \
    node-v26.13.0-linux-x64.tar.xz d28a96af6c38596f6d9d97c0ee531c13d238d757742387d1928de822d959e997
}

check_node() {
  version=$(bin/node --version)
  printf 'Node version: %s\n' "$version"
  test "$version" = v26.13.0
}

extract_bun() {
  unzip -q bun-linux-x64.zip
  mv bun-linux-x64/bun bin/
}

extract_node() {
  tar -xf node-v26.13.0-linux-x64.tar.xz node-v26.13.0-linux-x64/bin/node
  mv node-v26.13.0-linux-x64/bin/node bin/
}

install_publish_tools() {
  retries=0
  download_bun
  download_node
  # Full npm distribution (including bundled dependencies); digest checked against npm's dist.integrity.
  fetch https://registry.npmjs.org/npm/-/npm-11.21.0.tgz \
    npm-11.21.0.tgz 783e7c92bf73b442fb800c2d6ef3921e86da8894a700fed45140e37916877482
  extract_bun
  extract_node
  mkdir npm
  tar -xf npm-11.21.0.tgz -C npm
  test ! -e npm/package/npmrc && test ! -L npm/package/npmrc
  check_bun
  check_node
  test "$(bin/node npm/package/bin/npm-cli.js --version)" = 11.21.0
  printf 'npm version: 11.21.0\n'
}

install_gzip() {
  fetch https://ftp.gnu.org/gnu/gzip/gzip-1.15.tar.xz \
    gzip-1.15.tar.xz 9aa0cc780dec156b8282844833b342ab7cb08c25d2cd9a1869cdd0df31deff48
  tar -xf gzip-1.15.tar.xz
  prefix=$PWD
  cd gzip-1.15
  ./configure --prefix="$prefix/gzip-prefix"
  make -j2
  cp gzip "$prefix/bin/"
}

install_brotli() {
  # Digest from Kitware's v3.31.6 SHA-256 manifest; resolve CMake independently of the runner PATH.
  fetch https://github.com/Kitware/CMake/releases/download/v3.31.6/cmake-3.31.6-linux-x86_64.tar.gz \
    cmake-3.31.6-linux-x86_64.tar.gz 5a1133ff103c71eb5120e2cc3de922733e7d8a26a98ae716397e8676adb367bf
  tar -xf cmake-3.31.6-linux-x86_64.tar.gz
  cmake="$PWD/cmake-3.31.6-linux-x86_64/bin/cmake"
  "$cmake" --version
  fetch https://github.com/google/brotli/archive/refs/tags/v1.2.0.tar.gz \
    brotli-1.2.0.tar.gz 816c96e8e8f193b40151dad7e8ff37b1221d019dbcb9c35cd3fadbfe6477dfec
  tar -xf brotli-1.2.0.tar.gz
  "$cmake" -S brotli-1.2.0 -B brotli-build -DCMAKE_BUILD_TYPE=Release -DBUILD_SHARED_LIBS=OFF -DBROTLI_DISABLE_TESTS=ON
  "$cmake" --build brotli-build --parallel 2 --target brotli
  cp brotli-build/brotli bin/
}

cd "$1"
retries=2
case "$2" in
  bun) download_bun; extract_bun; check_bun ;;
  node) download_node; extract_node; check_node ;;
  publish) install_publish_tools ;;
  gzip) install_gzip ;;
  brotli) install_brotli ;;
  *) exit 2 ;;
esac
