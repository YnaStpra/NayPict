export function shouldQuarantineUpload(params: {
  magicValid: boolean;
  declaredMime: string;
  detectedMime: string;
  size: number;
}): boolean {
  if (!params.magicValid) return true;
  if (params.size <= 0) return true;
  return Boolean(
    params.declaredMime && params.declaredMime !== params.detectedMime,
  );
}

export function validateImageDimensions(
  width: number,
  height: number,
): boolean {
  const maxWidth = Number(process.env.MAX_IMAGE_WIDTH) || 16384;
  const maxHeight = Number(process.env.MAX_IMAGE_HEIGHT) || 16384;
  const maxPixels = Number(process.env.MAX_IMAGE_PIXELS) || 268402689;
  return (
    width > 0 &&
    height > 0 &&
    width <= maxWidth &&
    height <= maxHeight &&
    width * height <= maxPixels
  );
}
