// Each batch owns one worker. The next crop is sent only after this one has
// returned, so no full contact sheet or queue of bitmaps is retained here.
let canvas: OffscreenCanvas | undefined;
self.onmessageerror = () => self.postMessage(null);
self.onmessage = async ({ data: tile }: MessageEvent<ImageBitmap>) => {
  try {
    const { width, height } = tile;
    canvas ??= new OffscreenCanvas(width, height);
    const ctx = canvas.getContext("2d");
    if (!ctx) throw Error();
    ctx.clearRect(0, 0, width, height);
    ctx.drawImage(tile, 0, 0);
    self.postMessage(await canvas.convertToBlob({ type: "image/png" }));
  } catch {
    self.postMessage(null);
  } finally {
    tile.close();
  }
};
export {};
