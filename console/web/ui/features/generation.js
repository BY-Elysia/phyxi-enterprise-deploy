const generationFields = [
  [
    "temperature",
    "温度",
    0,
    2,
    0.01,
    "降低数值使输出更集中；0 为确定性采样倾向。",
    true,
  ],
  [
    "top_p",
    "核采样概率",
    Number.MIN_VALUE,
    1,
    0.01,
    "范围大于 0 且不超过 1。通常优先调整温度或 top_p 其中一项。",
    true,
  ],
  [
    "max_tokens",
    "最大输出 Token 数",
    1,
    4294967295,
    1,
    "输出预算，仍受模型上下文和实际输入长度限制。",
    false,
  ],
  [
    "frequency_penalty",
    "频率惩罚",
    -2,
    2,
    0.01,
    "正值降低频繁出现的词的概率。",
    true,
  ],
  [
    "presence_penalty",
    "存在惩罚",
    -2,
    2,
    0.01,
    "正值降低已出现词的概率。",
    true,
  ],
  [
    "seed",
    "请求随机种子",
    0,
    4294967295,
    1,
    "可选；不保证跨引擎版本或硬件完全复现。",
    false,
  ],
];

const scenarioPresets = [
  {
    name: "精准代码 / 抽取",
    desc: "低温度，减少随机性",
    values: { temperature: "0", top_p: "0.95", frequency_penalty: "", presence_penalty: "" },
  },
  {
    name: "均衡对话",
    desc: "通用问答推荐",
    values: { temperature: "0.7", top_p: "0.9", frequency_penalty: "", presence_penalty: "" },
  },
  {
    name: "创意发散",
    desc: "更高多样性",
    values: { temperature: "1", top_p: "0.95", frequency_penalty: "0.2", presence_penalty: "0.2" },
  },
];

function element(tag, text) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  return node;
}

function syncSliderProgress(slider) {
  const min = Number(slider.min),
    max = Number(slider.max),
    val = Number(slider.value);
  const pct = max > min ? Math.max(0, Math.min(100, ((val - min) / (max - min)) * 100)) : 0;
  slider.style.setProperty("--progress", pct.toFixed(1) + "%");
}

function generationInputs(data, { inline = false } = {}) {
  const section = element("section");
  section.className = inline ? "request-fields" : "vllm-options";
  const grid = element("div");
  grid.className = inline ? "request-rows" : "vllm-grid";
  section.append(grid);
  const advanced = element("details");
  if (inline) {
    advanced.append(element("summary", "高级参数"));
    section.append(advanced);
  }
  function row(label, key, input, help, extra, sliderSpec) {
    const field = element("label");
    const caption = element("span", label);
    caption.append(element("code", key));
    input.name = "generation_" + key;
    input.setAttribute("aria-label", label);

    if (inline && sliderSpec) {
      const controlWrap = element("div");
      controlWrap.className = "range-number-pair";
      const slider = element("input");
      slider.type = "range";
      slider.min = sliderSpec.min;
      slider.max = sliderSpec.max;
      slider.step = sliderSpec.step;
      slider.setAttribute("aria-label", label + "滑块");
      slider.tabIndex = -1;
      const syncFromNumber = () => {
        const v = Number(input.value);
        slider.value = input.value !== "" && Number.isFinite(v)
          ? String(Math.min(sliderSpec.max, Math.max(sliderSpec.min, v)))
          : String(sliderSpec.fallback);
        slider.dataset.empty = String(input.value === "");
        syncSliderProgress(slider);
      };
      slider.oninput = () => {
        input.value = slider.value;
        slider.dataset.empty = "false";
        syncSliderProgress(slider);
        input.dispatchEvent(new Event("input", { bubbles: true }));
      };
      input.addEventListener("input", syncFromNumber);
      syncFromNumber();
      controlWrap.append(slider, input);
      field.append(caption, controlWrap);
    } else {
      field.append(caption, input);
    }
    if (help) field.append(element("small", help));
    (inline && extra ? advanced : grid).append(field);
    if (extra && data.generation?.[key] != null) advanced.open = true;
  }
  for (const [key, label, min, max, step, help, hasSlider] of generationFields) {
    const input = element("input");
    input.type = "number";
    input.min = min;
    input.max = max;
    input.step = step === 1 ? "1" : "any";
    input.placeholder = "服务默认";
    input.value = data.generation?.[key] ?? "";
    const sliderSpec = hasSlider
      ? {
          min: key === "top_p" ? 0.05 : min,
          max,
          step: key === "top_p" ? 0.05 : 0.05,
          fallback: key === "top_p" ? 1 : key === "temperature" ? 0.7 : 0,
        }
      : null;
    row(
      label,
      key,
      input,
      inline ? "" : help,
      !["temperature", "top_p", "max_tokens"].includes(key),
      sliderSpec,
    );
  }
  const stop = element("textarea");
  stop.rows = 2;
  stop.placeholder = '["结束"]';
  stop.value =
    data.generation?.stop == null ? "" : JSON.stringify(data.generation.stop);
  row("停止序列", "stop", stop, "JSON 字符串数组，最多 4 项。", true, null);
  return section;
}

function clearFields(section) {
  for (const input of section.querySelectorAll("input:not([type=range]),textarea")) {
    input.value = "";
    input.dispatchEvent(new Event("input", { bubbles: true }));
  }
}

export function addGenerationEditor(data, { target, button }) {
  const section = generationInputs(data);
  const clear = button("清空生成预设", () => clearFields(section));
  clear.type = "button";
  clear.className = "quiet";
  section.append(clear);
  target.append(section);
}

export function requestSettings(root, record, save, docsHref) {
  const form = element("form");
  form.className = "request-settings project-panel";
  const heading = element("h3", "请求默认值");
  const note = element(
    "p",
    "留空使用模型服务默认值。发布后，这些参数会出现在接口示例和客户端配置中。",
  );

  const presetsBar = element("div");
  presetsBar.className = "generation-presets";
  presetsBar.setAttribute("role", "group");
  presetsBar.setAttribute("aria-label", "常用场景预设");
  const presetsLabel = element("span", "快速预设");
  presetsLabel.className = "generation-presets-label";
  presetsBar.append(presetsLabel);

  const fields = generationInputs(record.data, { inline: true });
  for (const preset of scenarioPresets) {
    const btn = element("button", preset.name);
    btn.type = "button";
    btn.className = "generation-preset-btn";
    btn.title = preset.desc;
    btn.onclick = () => {
      for (const [k, v] of Object.entries(preset.values)) {
        const input = form.elements["generation_" + k];
        if (input) {
          input.value = v;
          input.dispatchEvent(new Event("input", { bubbles: true }));
        }
      }
    };
    presetsBar.append(btn);
  }

  const footer = element("footer"),
    clear = element("button", "清空参数"),
    submit = element("button", "保存参数");
  clear.type = "button";
  submit.type = "submit";
  submit.className = "primary";
  const status = element("span");
  status.setAttribute("role", "status");
  const values = () =>
    Array.from(
      fields.querySelectorAll("input:not([type=range]),textarea"),
      (el) => el.value,
    );
  let baseline = values(),
    saving = false;
  function changed() {
    const current = values(),
      dirty = current.some((value, i) => value !== baseline[i]);
    submit.disabled = saving || !dirty;
    clear.disabled = saving || !current.some(Boolean);
    status.textContent = dirty ? "有未保存的更改" : "";
  }
  clear.onclick = () => clearFields(fields);
  form.oninput = changed;
  form.onsubmit = async (event) => {
    event.preventDefault();
    if (saving || submit.disabled) return;
    saving = true;
    changed();
    fields.inert = true;
    try {
      await save(readGeneration(form));
      baseline = values();
      saving = false;
      changed();
      const link = element("a", "查看发布配置");
      link.href = docsHref;
      status.replaceChildren("已保存　", link);
    } catch (error) {
      saving = false;
      changed();
      status.textContent = error.message;
    } finally {
      fields.inert = false;
    }
  };
  footer.append(clear, status, submit);
  form.append(heading, note, presetsBar, fields, footer);
  root.append(form);
  changed();
}

export function readGeneration(form) {
  const value = {};
  for (const [key] of generationFields) {
    const s = form.elements["generation_" + key].value.trim();
    if (s !== "") {
      const n = Number(s);
      if (!Number.isFinite(n)) throw Error("生成预设 " + key + " 必须是数值");
      value[key] = n;
    }
  }
  const stop = form.elements.generation_stop.value.trim();
  if (stop) {
    try {
      value.stop = JSON.parse(stop);
    } catch {
      throw Error('stop 必须是 JSON 字符串数组，例如 ["结束"]');
    }
    if (
      !Array.isArray(value.stop) ||
      value.stop.some((s) => typeof s !== "string")
    )
      throw Error("stop 必须是 JSON 字符串数组");
  }
  return value;
}
