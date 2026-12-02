// The repository's own scripts and lint rules (tools/scripts, tools/eslint) get the same lint as
// the apps and libraries, so the code-shape limits hold here too (tools/eslint/shape.mjs).
//
// tools/project.json drops the graph edge tools -> web ("!web"): card-glyph-widths.mjs, a script
// run by hand, reads apps/web's card metrics, while web-ui's eslint config loads tools/eslint, so
// the edge would make a cycle web -> web-ui -> tools -> web that the module-boundaries rule refuses.
import baseConfig from '../eslint.config.mjs';

export default [...baseConfig];
