/** @type {import('tailwindcss').Config} */
export default {
  content: ["./index.html", "./src/**/*.{ts,tsx}"],
  theme: {
    extend: {
      colors: {
        // 对齐 web3D design-tokens：主蓝 #3b82f6 / 底 #0a0a18（P1，见 docs/web4D插件化引擎规范-v1.0.md §5）
        // primary.cyan 旧 key 已删（引用 0，2026-11-16 实测）；裸 primary 的 67 处引用自动跟随 DEFAULT
        primary: { DEFAULT: "#3B82F6", blue: "#3B82F6", violet: "#8B5CF6" },
        ink: { 900: "#0A0A18", 800: "#16162E", 700: "#141432" },
        mist: { 100: "#E5E7EB", 200: "#94A3B8" },
      },
      // 零外链：系统栈近似 web3D 的 Inter，无 Poppins（本机未装，原来也只是空回退）
      fontFamily: { sans: ["Segoe UI", "Microsoft YaHei", "system-ui", "sans-serif"] },
      boxShadow: { glow: "0 0 24px rgba(59,130,246,.35)" },
    },
  },
  plugins: [require("tailwindcss-animate")],
};
