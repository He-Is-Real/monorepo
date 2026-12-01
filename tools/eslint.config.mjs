// The repository's own scripts and lint rules (tools/scripts, tools/eslint) get the same lint as
// the apps and libraries, so the code-shape limits hold here too (tools/eslint/shape.mjs).
import baseConfig from '../eslint.config.mjs';

export default [...baseConfig];
