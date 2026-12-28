// Speech into the field: the person sees the text and decides what to do with it. The recording is turned into WAV here,
// the one format every speech model takes, and is not kept anywhere.
import { ask, call, CallError, on, shared, toast } from "./api.mjs";
import { button, h, icon, replace } from "./dom.mjs";

const RATE = 16000;
const MAX_MS = 5 * 60 * 1000;
const MIN_SECONDS = 0.4;
// Quieter than this is a switched-off microphone: a request would be paid for nothing.
const SILENCE = 0.004;

const REASONS = {
  NotAllowedError: "Windows не даёт доступ к микрофону. Разреши его: Параметры → Конфиденциальность и защита → Микрофон.",
  NotFoundError: "Микрофон не найден. Подключи его и попробуй ещё раз.",
  NotReadableError: "Микрофон занят другой программой."
};

function toWav(samples) {
  const view = new DataView(new ArrayBuffer(44 + samples.length * 2));
  const word = (at, text) => [...text].forEach((char, index) => view.setUint8(at + index, char.charCodeAt(0)));

  word(0, "RIFF");
  view.setUint32(4, 36 + samples.length * 2, true);
  word(8, "WAVEfmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, RATE, true);
  view.setUint32(28, RATE * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  word(36, "data");
  view.setUint32(40, samples.length * 2, true);
  samples.forEach((value, index) => view.setInt16(44 + index * 2, Math.round(Math.max(-1, Math.min(1, value)) * 32767), true));
  return new Uint8Array(view.buffer);
}

// The browser decodes and resamples by itself; several channels become one.
async function prepare(blob) {
  const sound = await new OfflineAudioContext(1, 1, RATE).decodeAudioData(await blob.arrayBuffer());
  const channels = Array.from({ length: sound.numberOfChannels }, (_, index) => sound.getChannelData(index));
  const samples = channels[0].map((_, at) => channels.reduce((sum, channel) => sum + channel[at], 0) / channels.length);

  if (sound.duration < MIN_SECONDS) throw new CallError({ code: "TOO_SHORT", message: "Запись слишком короткая." });
  if (!samples.some((value) => Math.abs(value) > SILENCE)) throw new CallError({ code: "SILENCE", message: "В записи тишина. Проверь, тот ли микрофон выбран в Windows." });
  return toWav(samples);
}

export function createMic(onText) {
  const node = h("span", { class: "mic" });
  let recording = null;

  const idle = () => replace(node, h("button", { type: "button", class: "icon-button", title: "Продиктовать", "aria-label": "Продиктовать", onclick: start }, icon("mic")));

  async function recognize(audio) {
    replace(node, h("span", { class: "hint" }, "Расшифровываю…"), button("Отменить", () => call("chat.cancel"), { kind: "small ghost" }));
    try {
      const { text } = await ask("chat.transcribe", { audio });

      idle();
      onText(text);
    } catch (error) {
      if (error.code === "CANCELLED") {
        idle();
        return;
      }
      toast(error.message, { problem: true });
      // What was said is not lost because of a lost connection.
      replace(node, button("Расшифровать ещё раз", () => recognize(audio), { kind: "small" }), button("Убрать", idle, { kind: "small ghost" }));
    }
  }

  async function start() {
    if (recording) return;

    // Known before the person starts to speak.
    if (!shared.state.key.set) {
      toast("Для диктовки нужен ключ OpenRouter: добавь его в настройках.", { problem: true });
      return;
    }

    let gone = false;
    let stream;

    // The device opens slowly: a second press must not open it twice, nor a hidden window be recorded.
    recording = { finish: () => { gone = true; } };
    try {
      await call("mic.allow");
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch (error) {
      recording = null;
      toast(REASONS[error.name] || "Микрофон не включился.", { problem: true });
      return;
    }

    if (gone) {
      recording = null;
      stream.getTracks().forEach((track) => track.stop());
      return;
    }

    const recorder = new MediaRecorder(stream);
    const parts = [];
    const clock = h("span", { class: "mic-clock", role: "timer" }, "0:00");
    const started = Date.now();
    let keep = true;
    const stop = (next) => {
      if (recorder.state === "inactive") return;

      keep = next;
      recorder.stop();
    };
    const timer = setInterval(() => {
      const seconds = Math.floor((Date.now() - started) / 1000);

      clock.textContent = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
      if (Date.now() - started > MAX_MS) stop(true);
    }, 250);

    // It also stops by itself, when the microphone is unplugged.
    recorder.onstop = async () => {
      recording = null;
      clearInterval(timer);
      stream.getTracks().forEach((track) => track.stop());
      if (!keep) {
        idle();
        return;
      }
      try {
        await recognize(await prepare(new Blob(parts, { type: recorder.mimeType })));
      } catch (error) {
        idle();
        toast(error instanceof CallError ? error.message : "Запись не прочиталась. Попробуй ещё раз.", { problem: true });
      }
    };

    recording = { finish: () => stop(true) };
    recorder.ondataavailable = ({ data }) => parts.push(data);
    recorder.start(1000);
    replace(node, h("span", { class: "pulse", "aria-hidden": "true" }), clock, button("Готово", () => stop(true), { kind: "small primary" }), button("Отмена", () => stop(false), { kind: "small ghost" }));
  }

  // The clock is out of sight: nobody should be recorded without seeing it.
  window.spark.onEvent(({ kind }) => {
    if (kind === "hidden") recording?.finish();
  });
  on("left", () => recording?.finish());
  idle();
  return { node };
}

export function insertText(input, text) {
  const { selectionStart: from, selectionEnd: to, value } = input;
  const before = value.slice(0, from);

  input.setRangeText(`${before && !/\s$/.test(before) ? " " : ""}${text}`, from, to, "end");
  input.focus();
}
