/** @type {import('tailwindcss').Config} */
export default {
  content: ["./index.html", "./src/**/*.{ts,tsx}"],
  theme: {
    extend: {
      colors: {
        primary: { DEFAULT: "#22D3EE", cyan: "#22D3EE", blue: "#3B82F6", violet: "#8B5CF6" },
        ink: { 900: "#0A0E17", 800: "#111827", 700: "#1A2235" },
        mist: { 100: "#E5E7EB", 200: "#94A3B8" },
      },
      fontFamily: { sans: ["Poppins", "Segoe UI", "system-ui", "sans-serif"] },
      boxShadow: { glow: "0 0 24px rgba(34,211,238,.35)" },
    },
  },
  plugins: [require("tailwindcss-animate")],
};
