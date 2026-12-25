import type { Config } from "tailwindcss";
export default { content: ["./src/**/*.{js,ts,jsx,tsx,mdx}"], theme: { extend: { colors: { navy: "#101827", blue: "#2563EB", ink: "#0F172A", muted: "#64748B" }, boxShadow: { card: "0 1px 2px rgba(15,23,42,.04), 0 8px 28px rgba(15,23,42,.035)" } } }, plugins: [] } satisfies Config;
