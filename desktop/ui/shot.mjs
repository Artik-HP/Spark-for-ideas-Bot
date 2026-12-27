// The captured screen under the pointer: the person draws a rectangle, its place goes to the main process as shares of
// the screen, so the scale of the display does not matter.
const canvas = document.getElementById("screen");
const tip = document.getElementById("tip");
const MIN = 6;
let picture = null;
let from = null;

const cancel = () => window.spark.call("shot.cancel", {});
const between = (event) => ({
  x: Math.min(from.x, event.clientX), y: Math.min(from.y, event.clientY),
  width: Math.abs(event.clientX - from.x), height: Math.abs(event.clientY - from.y)
});

function draw(area) {
  const context = canvas.getContext("2d");
  const { width, height } = canvas;
  const [kx, ky] = [width / innerWidth, height / innerHeight];

  context.drawImage(picture, 0, 0, width, height);
  context.fillStyle = "rgba(10, 10, 20, 0.45)";
  context.fillRect(0, 0, width, height);
  if (!area?.width || !area.height) return;

  const place = [area.x * kx, area.y * ky, area.width * kx, area.height * ky];

  context.drawImage(picture, ...place, ...place);
  context.strokeStyle = "#ffc233";
  context.lineWidth = 2 * kx;
  context.strokeRect(...place);
}

canvas.addEventListener("pointerdown", (event) => {
  if (event.button !== 0) {
    cancel();
    return;
  }

  tip.hidden = true;
  from = { x: event.clientX, y: event.clientY };
  canvas.setPointerCapture(event.pointerId);
});
canvas.addEventListener("pointermove", (event) => {
  if (from && picture) draw(between(event));
});
canvas.addEventListener("pointerup", (event) => {
  if (!from) return;

  const area = between(event);

  from = null;
  // A click without a movement: the person starts again.
  if (area.width < MIN || area.height < MIN) {
    tip.hidden = false;
    draw();
    return;
  }

  const inside = (value) => Math.min(1, Math.max(0, value));

  window.spark.call("shot.take", { x: inside(area.x / innerWidth), y: inside(area.y / innerHeight), width: inside(area.width / innerWidth), height: inside(area.height / innerHeight) });
});
document.addEventListener("contextmenu", (event) => event.preventDefault());
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape") cancel();
});

const { value } = await window.spark.call("shot.view", {});

if (value?.bytes) {
  picture = await createImageBitmap(new Blob([value.bytes]));
  canvas.width = picture.width;
  canvas.height = picture.height;
  draw();
} else {
  cancel();
}
