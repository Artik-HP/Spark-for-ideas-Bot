import { attempt, call, toast } from "../api.mjs";
import { button, choices, field, h, replace } from "../dom.mjs";

// Frames (time, budget, platform, format, skills) and the taste learned from votes.
export function createProfileScreen() {
  const body = h("div", { class: "stack" });

  function draw({ frame, taste, options, presets }) {
    const wish = { time: "", budget: "", platform: "", format: "", skills: "", ...frame };
    const save = (next) => attempt(async () => {
      draw(await call("profile.frame", next));
      toast("Рамки сохранены: под них подбираются искры и идеи.");
    });
    const skills = h("input", { type: "text", maxlength: 200, value: wish.skills, placeholder: "Например: Python, рисую, есть 3D-принтер", onchange: () => save({ ...wish, skills: skills.value }) });

    replace(body,
      h("div", { class: "row" }, h("span", { class: "hint" }, "Готовые наборы"), presets.map(({ label, frame: preset }) => button(label, () => save({ time: "", budget: "", platform: "", format: "", skills: wish.skills, ...preset }), { kind: "small ghost" }))),
      options.map(({ name, label, values }) => field(label[0].toUpperCase() + label.slice(1), choices(label, [{ value: "", label: "не важно" }, ...values], (value) => save({ ...wish, [name]: value }), { value: wish[name] }))),
      field("Навыки и вещи под рукой", skills),
      h("section", { class: "stack taste" },
        h("h2", {}, "Вкус"),
        taste.signals
          ? [
            h("p", {}, `Учтено оценок: ${taste.signals}.${taste.more.length || taste.less.length ? "" : " Предпочтений пока не видно, нужно ещё несколько."}`),
            taste.more.length ? h("p", {}, h("strong", {}, "Чаще: "), taste.more.join(", ")) : null,
            taste.less.length ? h("p", {}, h("strong", {}, "Реже: "), taste.less.join(", ")) : null,
            h("p", { class: "hint" }, "Каждая пятая искра идёт без учёта вкуса, чтобы оставались сюрпризы."),
            button("Забыть вкус", () => attempt(async () => {
              draw(await call("profile.forgetTaste"));
              toast("Вкус забыт: искры снова берутся поровну.");
            }), { kind: "ghost" })
          ].filter(Boolean)
          : h("p", { class: "hint" }, "Оценивай искры, и похожее на понравившееся будет выпадать чаще.")));
  }

  return {
    node: h("div", { class: "page" }, h("header", { class: "page-head" }, h("h1", {}, "Рамки и вкус")), h("p", { class: "hint" }, "Рамки действуют на случайные искры и идеи. На челлендж дня и искры по коду — нет: они у всех одинаковые."), body),
    show: async () => draw(await call("profile.get"))
  };
}
