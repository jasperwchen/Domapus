import type { Config } from "tailwindcss";
import tailwindcssAnimate from "tailwindcss-animate";

export default {
	darkMode: ["class"],
	content: ["./src/**/*.{ts,tsx}"],
	theme: {
		extend: {
			colors: Object.fromEntries([
				'border', 'input', 'ring', 'background', 'foreground',
				'primary', 'primary-foreground', 'secondary', 'secondary-foreground',
				'destructive', 'destructive-foreground', 'muted', 'muted-foreground',
				'accent', 'accent-foreground', 'popover', 'popover-foreground', 'card',
				'dashboard-bg', 'dashboard-panel', 'dashboard-border',
				'dashboard-text-primary', 'dashboard-text-secondary',
			].map(token => [token, `hsl(var(--${token}))` as const])),
			borderRadius: {
				lg: 'var(--radius)',
				md: 'calc(var(--radius) - 2px)',
				sm: 'calc(var(--radius) - 4px)'
			},
			fontFamily: {
				logo: ['Inter', 'sans-serif'],
			},
		}
	},
	plugins: [tailwindcssAnimate],
} satisfies Config;
