import config from '../../order-flow/vite.config.ts';
export default (env) => {
  const base = config(env);
  base.plugins.unshift({
    name: 'verify-with-original-header',
    enforce: 'pre',
    transform(code,id) {
      if (id.endsWith('/MarketPulseHeader.tsx')) {
        const before = code.split('\n').filter(line=> !line.includes('ThemeToggle') && !line.includes('applyTheme')).join('\n');
        if (before===code) throw new Error('Could not restore header');
        return before;
      }
      if (id.endsWith('/applyTheme.ts')) return code.replace(/export function readStoredTheme[\s\S]*?\n\}/, `export function readStoredTheme(): ThemeMode {
  try { return localStorage.getItem('preferredTheme') === 'dark' ? 'dark' : 'light'; } catch { return 'light'; }
}`);
    }
  });
  return base;
};
