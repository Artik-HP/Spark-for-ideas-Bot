// A picture for the model: any format the window can read, drawn anew. That makes a large photo small enough and leaves
// behind what a file knows besides the picture, such as the place where it was taken.
import { CallError } from "./api.mjs";

const MAX_SIDE = 2048;
// A screenshot with text stays exact; a photo of this size in PNG would only cost more time.
const MAX_PNG_CHARS = 2_000_000;

export async function readPicture(blob) {
  let source;

  try {
    source = await createImageBitmap(blob);
  } catch {
    throw new CallError({ code: "BAD_PICTURE", message: "Эта картинка не читается. Подойдут PNG, JPEG, WebP, GIF и BMP." });
  }

  const scale = Math.min(1, MAX_SIDE / Math.max(source.width, source.height));
  const canvas = document.createElement("canvas");
  const context = canvas.getContext("2d");

  canvas.width = Math.max(1, Math.round(source.width * scale));
  canvas.height = Math.max(1, Math.round(source.height * scale));
  // JPEG has no transparency: without this it would turn black.
  context.fillStyle = "#ffffff";
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(source, 0, 0, canvas.width, canvas.height);
  source.close();

  const exact = canvas.toDataURL("image/png");

  return { canvas, data: exact.length <= MAX_PNG_CHARS ? exact : canvas.toDataURL("image/jpeg", 0.9) };
}
