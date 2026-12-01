import { Container, Graphics, Sprite, Texture } from "pixi.js";

const textureCache = new Map<string, Texture>();
const loadingUrls = new Set<string>();
const listeners = new Set<() => void>();
let cachedCeoAvatarUrl: string | null | undefined = undefined;
let fetchingCeoAvatar = false;

export function subscribeAvatarTextureReady(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

function notifyReady() {
  for (const fn of listeners) {
    try { fn(); } catch {}
  }
}

export function setCachedCeoAvatarUrl(url: string | null) {
  cachedCeoAvatarUrl = url;
  notifyReady();
}

export function getCeoAvatarUrl(): string | null {
  if (cachedCeoAvatarUrl !== undefined) return cachedCeoAvatarUrl;
  if (!fetchingCeoAvatar && typeof window !== "undefined") {
    fetchingCeoAvatar = true;
    fetch("/api/clawscorp/me", { credentials: "same-origin" })
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        cachedCeoAvatarUrl = data?.ceo_avatar_url ?? null;
        if (cachedCeoAvatarUrl) notifyReady();
      })
      .catch(() => { cachedCeoAvatarUrl = null; })
      .finally(() => { fetchingCeoAvatar = false; });
  }
  return null;
}

export function getCachedAvatarTexture(url: string | null | undefined): Texture | null {
  if (!url) return null;
  const hit = textureCache.get(url);
  if (hit) return hit;
  if (!loadingUrls.has(url) && typeof window !== "undefined") {
    loadingUrls.add(url);
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => {
      try {
        textureCache.set(url, Texture.from(img));
        notifyReady();
      } catch {}
    };
    img.onerror = () => loadingUrls.delete(url);
    img.src = url;
  }
  return null;
}

export function addCircularPortrait(
  parent: Container,
  texture: Texture,
  radius: number,
  ringColor: number,
  x = 0,
  y = 0,
): void {
  const wrap = new Container();
  wrap.position.set(x, y);

  const sprite = new Sprite(texture);
  sprite.anchor.set(0.5, 0.5);
  const scale = (radius * 2) / Math.max(1, Math.min(texture.width, texture.height));
  sprite.scale.set(scale);

  const mask = new Graphics().circle(0, 0, radius).fill(0xffffff);
  wrap.addChild(mask);
  sprite.mask = mask;
  wrap.addChild(sprite);

  const ring = new Graphics().circle(0, 0, radius + 0.5).stroke({ width: 2, color: ringColor });
  wrap.addChild(ring);
  parent.addChild(wrap);
}

export async function shrinkImageFileToDataUrl(file: File, maxSize = 256): Promise<string> {
  const bitmap = await createImageBitmap(file);
  const canvas = document.createElement("canvas");
  canvas.width = maxSize;
  canvas.height = maxSize;
  const ctx = canvas.getContext("2d")!;
  const side = Math.min(bitmap.width, bitmap.height);
  const sx = (bitmap.width - side) / 2;
  const sy = (bitmap.height - side) / 2;
  ctx.drawImage(bitmap, sx, sy, side, side, 0, 0, maxSize, maxSize);
  bitmap.close();
  return canvas.toDataURL("image/webp", 0.88);
}
