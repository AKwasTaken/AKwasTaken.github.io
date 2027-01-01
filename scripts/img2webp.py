### Usage

# pip install pillow

# 1. **Convert everything in the current folder (default 350 KB):**
# python img2webp.py


# 2. **Convert everything to a tighter limit (e.g., 200 KB):**
# python img2webp.py --size 200


# 3. **Convert one specific image:**
# python img2webp.py --file photo.png


# 4. **Convert one specific image with custom ceiling:**
# python img2webp.py --file banner.jpg --size 150


import argparse
import io
import os
import shutil
import tempfile
from pathlib import Path

from PIL import Image

SUPPORTED_EXTENSIONS = {
    ".jpg", ".jpeg", ".png", ".bmp", ".tiff", ".tif", ".gif"
}


def select_mode(img: Image.Image) -> str:
    has_alpha = (
        img.mode in ("RGBA", "LA", "PA")
        or (img.mode == "P" and "transparency" in img.info)
    )
    return "RGBA" if has_alpha else "RGB"


def save_webp_to_bytes(
    img: Image.Image,
    quality: int,
    method: int,
    exact: bool = False,
) -> tuple[bytes, int]:
    buf = io.BytesIO()
    save_kwargs = {"format": "WEBP", "quality": quality, "method": method}
    if exact and img.mode == "RGBA":
        save_kwargs["exact"] = True
    img.save(buf, **save_kwargs)
    data = buf.getvalue()
    buf.close()
    return data, len(data)


def encode_under_limit(
    img: Image.Image,
    max_bytes: int,
    search_method: int,
    final_method: int,
    min_side: int = 16,
    scale_step: float = 0.85,
) -> tuple[bytes, int, tuple[int, int], int] | None:
    working = img
    current_size = working.size

    while True:
        low, high = 15, 95
        best_quality = None
        best_data = None

        while low <= high:
            mid = (low + high) // 2
            data, size = save_webp_to_bytes(working, quality=mid, method=search_method)
            if size <= max_bytes:
                best_quality = mid
                best_data = data
                low = mid + 1
            else:
                high = mid - 1

        if best_quality is not None:
            if final_method != search_method and best_data is not None:
                final_data, final_size = save_webp_to_bytes(
                    working,
                    quality=best_quality,
                    method=final_method,
                    exact=True,
                )
                if final_size <= max_bytes:
                    return final_data, final_size, current_size, best_quality
            return best_data, len(best_data), current_size, best_quality

        w, h = working.size
        new_w = max(1, int(w * scale_step))
        new_h = max(1, int(h * scale_step))
        if min(new_w, new_h) < min_side or (new_w, new_h) == (w, h):
            return None

        resized = working.resize((new_w, new_h), Image.Resampling.LANCZOS)
        if working is not img:
            working.close()
        working = resized
        current_size = working.size


def move_to_archive(image_path: Path, archive_dir: Path) -> Path:
    archive_dir.mkdir(parents=True, exist_ok=True)
    target_dest = archive_dir / image_path.name
    counter = 1
    while target_dest.exists():
        target_dest = archive_dir / f"{image_path.stem}_old{counter}{image_path.suffix}"
        counter += 1
    shutil.move(str(image_path), str(target_dest))
    return target_dest


def write_atomic(output_path: Path, data: bytes) -> None:
    output_path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp_name = tempfile.mkstemp(dir=str(output_path.parent), prefix=".tmp_")
    try:
        with os.fdopen(fd, "wb") as tmp_file:
            tmp_file.write(data)
        os.replace(tmp_name, output_path)
    except Exception:
        if os.path.exists(tmp_name):
            os.unlink(tmp_name)
        raise


def compress_to_webp(
    image_path: Path,
    max_kb: int = 350,
    archive_dir: Path | None = None,
    max_dim: int | None = None,
    search_method: int = 3,
    final_method: int = 6,
    allow_bomb: bool = False,
) -> bool:
    max_bytes = max_kb * 1024
    output_path = image_path.with_suffix(".webp")

    if allow_bomb:
        Image.MAX_IMAGE_PIXELS = None

    try:
        with Image.open(image_path) as img:
            target_mode = select_mode(img)
            if img.mode != target_mode:
                converted = img.convert(target_mode)
                img.close()
                working = converted
            else:
                working = img

            try:
                if max_dim and max(working.size) > max_dim:
                    w, h = working.size
                    ratio = max_dim / max(w, h)
                    new_size = (max(1, int(w * ratio)), max(1, int(h * ratio)))
                    resized = working.resize(new_size, Image.Resampling.LANCZOS)
                    if working is not img:
                        working.close()
                    working = resized

                result = encode_under_limit(
                    working,
                    max_bytes=max_bytes,
                    search_method=search_method,
                    final_method=final_method,
                )
            finally:
                if working is not img:
                    working.close()

        if result is None:
            print(f"[!] Warning: Cannot shrink {image_path.name} below {max_kb} KB.")
            return False

        data, size, final_dims, quality = result
        write_atomic(output_path, data)
        print(
            f"[✓] {image_path.name} -> {output_path.name} "
            f"({size / 1024:.1f} KB, q={quality}, {final_dims[0]}x{final_dims[1]})"
        )

        if archive_dir is not None:
            moved_to = move_to_archive(image_path, archive_dir)
            try:
                rel = moved_to.relative_to(image_path.parent)
            except ValueError:
                rel = moved_to
            print(f"    └─ Moved original to: {rel}")

        return True

    except Exception as exc:
        print(f"[✗] Failed {image_path.name}: {exc}")
        return False


def main() -> None:
    parser = argparse.ArgumentParser(
        description="Convert images to WebP under a size limit with lower memory/CPU overhead."
    )
    parser.add_argument("-f", "--file", type=Path, default=None, help="Single image to convert.")
    parser.add_argument("-s", "--size", type=int, default=350, help="Target max size in KB (default: 350).")
    parser.add_argument("--max-dim", type=int, default=4096, help="Optional initial max width/height (0 disables).")
    parser.add_argument("--search-method", type=int, default=3, choices=range(0, 7), help="WebP method during search.")
    parser.add_argument("--final-method", type=int, default=6, choices=range(0, 7), help="WebP method for final save.")
    parser.add_argument("--allow-bomb", action="store_true", help="Disable Pillow decompression bomb limit.")
    args = parser.parse_args()

    max_dim = args.max_dim if args.max_dim and args.max_dim > 0 else None

    if args.file:
        target = args.file
        if not target.exists() or not target.is_file():
            print(f"Error: Provided file '{target}' does not exist.")
            return
        compress_to_webp(
            target,
            max_kb=args.size,
            archive_dir=target.parent / "old",
            max_dim=max_dim,
            search_method=args.search_method,
            final_method=args.final_method,
            allow_bomb=args.allow_bomb,
        )
        return

    current_dir = Path.cwd()
    archive_dir = current_dir / "old"
    images = [
        f for f in current_dir.iterdir()
        if f.is_file() and f.suffix.lower() in SUPPORTED_EXTENSIONS
    ]

    if not images:
        print("No supported images found in the current directory.")
        return

    for file in images:
        compress_to_webp(
            file,
            max_kb=args.size,
            archive_dir=archive_dir,
            max_dim=max_dim,
            search_method=args.search_method,
            final_method=args.final_method,
            allow_bomb=args.allow_bomb,
        )


if __name__ == "__main__":
    main()
