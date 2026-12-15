import { t as tr } from "./i18n";
import { useState } from "react";
const packs = [
  {
    label: "表情",
    keywords: "smile face happy 表情 开心 笑",
    icon: "😀",
    items:
      "😀 😃 😄 😁 😆 😅 😂 🤣 😊 🙂 🙃 😉 😌 😍 🥰 😘 😋 😛 😝 😜 🤪 🤨 🧐 🤓 😎 🥸 🤩 🥳 😏 😒 😞 😔 😟 😕 🙁 ☹️ 😣 😖 😫 😩 🥺 😢 😭 😤 😠 😡 🤬 🤯 😳 🥵 🥶 😱 😨 😰 😥 😓 🤗 🤔 🤭 🤫 🤥 😶 😐 😑 😬 🙄 😯 😦 😧 😮 😲 🥱 😴 🤤 😪 😵 🤐 🤢 🤮 🤧 😷 🤒 🤕 🤑 🤠 😈 👿 👹 👺 🤡 💩 👻 💀 👽 👾 🤖 🎃 😺 😸 😹 😻 😼 😽 🙀 😿 😾",
  },
  {
    label: "手势与心情",
    keywords: "hand thanks gesture 手 感谢 赞",
    icon: "👍",
    items:
      "👍 👎 👌 🤌 🤏 ✌️ 🤞 🤟 🤘 🤙 👋 🤚 🖐️ ✋ 🖖 👏 🙌 👐 🤲 🤝 🙏 ✍️ 💪 🫶 🫡 👀 ❤️ 🧡 💛 💚 💙 💜 🖤 🤍 🤎 💔 💖 💯",
  },
  {
    label: "工作与庆祝",
    keywords: "work party project 工作 项目 庆祝 文件",
    icon: "🎉",
    items:
      "🎉 🎊 🎈 🎁 🎀 🏆 🥇 ⭐ 🌟 ✨ ⚡ 🔥 💡 💻 🖥️ 📱 ⌨️ 🖱️ 🧠 🎨 📐 📏 🧩 🔍 📌 📎 📁 📂 🗂️ 📄 📊 📈 📉 📅 🗓️ 📝 ✏️ 🖊️ 🔧 🛠️ ⚙️ 🔒 🔓 🔑 📣 📢 🔔 💬 📧 📨 ✅ ❌ ❓ ❗ ⚠️ ⏳ ⌛ 🚀 🛸 🌍 🎯 🏁",
  },
  {
    label: "生活",
    keywords: "life food nature coffee 生活 咖啡 食物 自然",
    icon: "☕",
    items:
      "☕ 🍵 🧋 🥤 🍺 🥂 🍷 🍕 🍔 🍟 🍜 🍣 🍱 🍚 🍞 🥐 🥑 🍎 🍌 🍉 🍓 🍒 🍑 🍍 🥭 🍰 🎂 🍪 🍩 🍫 🍬 🐱 🐶 🐼 🦊 🐸 🐧 🦋 🐝 🌻 🌷 🌹 🌱 🌿 🍀 🌳 🌈 ☀️ 🌤️ ☁️ 🌧️ ❄️ 🌙 🌊 🏠 ✈️ 🚗 🚆 🚲 🎵 🎶 🎧 📷 🎮 📚 🛌",
  },
];
export function EmojiPicker({ onPick }: { onPick: (value: string) => void }) {
  const [pack, setPack] = useState(0),
    [search, setSearch] = useState("");
  const shown = search
    ? packs.filter((p) =>
        (p.label + p.keywords).toLowerCase().includes(search.toLowerCase()),
      )
    : [packs[pack]];
  return (
    <div className="emoji-menu" role="dialog" aria-label={tr("选择表情")}>
      <input
        aria-label={tr("搜索表情")}
        placeholder={tr("搜索表情或分类")}
        value={search}
        onChange={(e) => setSearch(e.target.value)}
      />
      <div className="emoji-categories">
        {packs.map((p, i) => (
          <button
            key={p.label}
            title={tr(p.label)}
            onClick={() => {
              setPack(i);
              setSearch("");
            }}
            aria-pressed={pack === i}
          >
            {p.icon}
          </button>
        ))}
      </div>
      <div className="emoji-grid">
        {[...new Set(shown.flatMap((p) => p.items.split(" ")))].map((item) => (
          <button key={item} aria-label={item} onClick={() => onPick(item)}>
            {item}
          </button>
        ))}
      </div>
    </div>
  );
}
