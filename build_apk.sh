#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")" && pwd)"
SDK_DIR="${ANDROID_HOME:-/opt/android-sdk}"
BUILD_TOOLS="$SDK_DIR/build-tools/35.0.0"
PLATFORM_JAR="$SDK_DIR/platforms/android-35/android.jar"

SRC_DIR="$ROOT_DIR/app/src/main"
BUILD_DIR="$ROOT_DIR/build"
OUT_APK="$ROOT_DIR/spoken-english-coach-v1.0.0.apk"
KEYSTORE="$ROOT_DIR/coach-release.jks"
KEY_ALIAS="coachkey"
KEY_PASS="${COACH_KEY_PASS:-coachandroid2026}"

rm -rf "$BUILD_DIR"
mkdir -p "$BUILD_DIR/res_compiled" "$BUILD_DIR/gen" "$BUILD_DIR/classes" "$BUILD_DIR/dex"

# 1. Generate clean studio-teal launcher icons if missing
python3 - "$SRC_DIR/res" <<'PY'
import math, struct, sys, zlib
from pathlib import Path

def write_png(path: Path, size: int) -> None:
    bg = (13, 107, 94, 255)   # Studio teal #0D6B5E
    fg = (255, 255, 255, 255) # Crisp white mic mark
    clear = (0, 0, 0, 0)
    corner_r = size * 0.22
    cx = size / 2.0
    cy = size / 2.0
    rows = []

    def inside_rounded_rect(x: float, y: float) -> bool:
        dx = max(abs(x - cx) - (size / 2.0 - corner_r), 0.0)
        dy = max(abs(y - cy) - (size / 2.0 - corner_r), 0.0)
        return (dx * dx + dy * dy) <= (corner_r * corner_r)

    def inside_mic(x: float, y: float) -> bool:
        nx = (x - cx) / size
        ny = (y - cy) / size
        # Capsule body
        if abs(nx) <= 0.11 and -0.22 <= ny <= 0.04:
            return True
        if (nx * nx + (ny + 0.18) ** 2) <= 0.11 ** 2:
            return True
        if (nx * nx + (ny - 0.02) ** 2) <= 0.11 ** 2:
            return True
        # Outer U-cradle arc
        d = math.hypot(nx, ny - 0.02)
        if ny >= -0.02 and 0.175 <= d <= 0.235:
            return True
        # Stem
        if abs(nx) <= 0.032 and 0.20 <= ny <= 0.31:
            return True
        # Base bar
        if abs(nx) <= 0.14 and 0.285 <= ny <= 0.335:
            return True
        return False

    for y in range(size):
        row = bytearray([0])  # filter type 0
        for x in range(size):
            px, py = x + 0.5, y + 0.5
            if not inside_rounded_rect(px, py):
                row.extend(clear)
            elif inside_mic(px, py):
                row.extend(fg)
            else:
                row.extend(bg)
        rows.append(bytes(row))

    raw = b"".join(rows)
    def chunk(tag: bytes, data: bytes) -> bytes:
        return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)

    ihdr = struct.pack(">IIBBBBB", size, size, 8, 6, 0, 0, 0)
    png = b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", ihdr) + chunk(b"IDAT", zlib.compress(raw, 9)) + chunk(b"IEND", b"")
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(png)

res_root = Path(sys.argv[1])
for folder, px in [
    ("mipmap-mdpi", 48),
    ("mipmap-hdpi", 72),
    ("mipmap-xhdpi", 96),
    ("mipmap-xxhdpi", 144),
    ("mipmap-xxxhdpi", 192),
]:
    write_png(res_root / folder / "ic_launcher.png", px)
print("Generated launcher icons.")
PY

# 2. Compile resources & link base APK with bundled assets
"$BUILD_TOOLS/aapt2" compile --dir "$SRC_DIR/res" -o "$BUILD_DIR/res_compiled.zip"
"$BUILD_TOOLS/aapt2" link \
  -o "$BUILD_DIR/unsigned-unaligned.apk" \
  -I "$PLATFORM_JAR" \
  --manifest "$SRC_DIR/AndroidManifest.xml" \
  -A "$SRC_DIR/assets" \
  --java "$BUILD_DIR/gen" \
  "$BUILD_DIR/res_compiled.zip" \
  --auto-add-overlay

# 3. Compile Java sources -> class files -> classes.dex
javac --release 11 -cp "$PLATFORM_JAR" -d "$BUILD_DIR/classes" \
  "$BUILD_DIR/gen/com/spokenenglish/coach/R.java" \
  "$SRC_DIR/java/com/spokenenglish/coach/MainActivity.java"

find "$BUILD_DIR/classes" -name '*.class' -print0 | xargs -0 \
  "$BUILD_TOOLS/d8" --lib "$PLATFORM_JAR" --min-api 24 --output "$BUILD_DIR/dex"

# 4. Add classes.dex to APK and zipalign
(
  cd "$BUILD_DIR/dex"
  zip -u "$BUILD_DIR/unsigned-unaligned.apk" classes.dex
)
"$BUILD_TOOLS/zipalign" -f -p 4 "$BUILD_DIR/unsigned-unaligned.apk" "$BUILD_DIR/unsigned-aligned.apk"

# 5. Generate signing keystore if missing and sign APK (v1 + v2 + v3)
if [ ! -f "$KEYSTORE" ]; then
  keytool -genkeypair -v \
    -keystore "$KEYSTORE" \
    -alias "$KEY_ALIAS" \
    -keyalg RSA -keysize 2048 -validity 10000 \
    -storepass "$KEY_PASS" -keypass "$KEY_PASS" \
    -dname "CN=Spoken English Coach, OU=Personal, O=CoachStudio, C=IN"
fi

"$BUILD_TOOLS/apksigner" sign \
  --ks "$KEYSTORE" \
  --ks-key-alias "$KEY_ALIAS" \
  --ks-pass "pass:$KEY_PASS" \
  --key-pass "pass:$KEY_PASS" \
  --out "$OUT_APK" \
  "$BUILD_DIR/unsigned-aligned.apk"

"$BUILD_TOOLS/apksigner" verify --print-certs "$OUT_APK"
ls -lh "$OUT_APK"
