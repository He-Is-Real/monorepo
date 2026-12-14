import jsxA11y from 'eslint-plugin-jsx-a11y';

// WC7 (Joel, 2026-12-14: "actually change WC7 to A but dont mandate it to run"): jsx-a11y's
// recommended rules for apps/web and libs/web-ui, every one as a warning. They show in the
// editor and in lint output and never fail a build; existing hits stay warnings until that
// code is next touched. The site's accessibility check that fails a build is the axe-core
// e2e test (apps/web/e2e/a11y.e2e.ts, WC5).
const asWarning = (setting) => {
  const [level, ...options] = Array.isArray(setting) ? setting : [setting];
  return level === 'off' || level === 0 ? 'off' : ['warn', ...options];
};

export const a11yWarnings = [
  {
    files: ['**/*.tsx', '**/*.jsx'],
    plugins: { 'jsx-a11y': jsxA11y },
    rules: Object.fromEntries(
      Object.entries(jsxA11y.flatConfigs.recommended.rules).map(
        ([rule, setting]) => [rule, asWarning(setting)],
      ),
    ),
  },
];
