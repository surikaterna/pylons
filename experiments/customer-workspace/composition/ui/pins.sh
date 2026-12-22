# Sourced by check.sh under set -euo pipefail. Verify private copies before import.
pin() {
  local name=$1 version=$2 expected=$3 actual
  local src="$cache/$1@$2@@@1" dst="$scratch/node_modules/$1"
  [[ -d $src && ! -L $src ]] || { echo "Missing cache directory: $src" >&2; exit 1; }
  cp -RP -- "$src" "$dst"
  (
    cd "$dst"
    [[ -f LICENSE && -s LICENSE && -f package.json ]]
    find . ! -type d ! -type f -print > "$scratch/invalid"
    [[ ! -s $scratch/invalid ]]
    actual=$(find . -type f -print0 | LC_ALL=C sort -z | xargs -0 sha256sum | sha256sum)
    [[ ${actual%% *} == "$expected" ]] || { echo "$name@$version: cache digest mismatch" >&2; exit 1; }
    "$bun" --no-install -e '
      const {name, version, license} = await Bun.file("package.json").json();
      if (name !== process.argv[1] || version !== process.argv[2] || license !== "MIT") throw Error("Unexpected UI package");
    ' "$name" "$version"
  )
}
mkdir -p "$scratch/node_modules/@types"
pin react 19.2.8 86881b0f5aa327b612ba9055dbc47f4776e2298ef4b15b15fb09439404f532a3
pin react-dom 19.2.8 552fe565019359c3a779938450e14f5950fa9cfe810d1b865f1c530fb92ca874
pin scheduler 0.27.0 744ca473da2b0f6bf537582a55cf06a129b66f106301e2e17a9abc079b66438b
pin @types/react 19.2.18 e07684647598ab490ea340fc58454187a9496ca100dcc577de2262ef33100fb2
pin @types/react-dom 19.2.5 cf2b7bb37f91aca80af7d079252ec52dc4df579eb168d6f5cfaf84e9be9918dd
pin csstype 3.2.3 01c44150301c69af5f3f1aa2c1bd812a5c0107061239ce8473bd1741549e6cee
