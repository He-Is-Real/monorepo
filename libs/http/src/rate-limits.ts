/**
 * `@heisreal/http/rate-limits`: the limits table, the sliding-window counter and which refusals
 * are logged, without NestJS, for web's proxy (apps/web/src/proxy.ts). The APIs import them from
 * `@heisreal/http`.
 */
export * from './lib/rate-limit/limits';
export * from './lib/rate-limit/sliding-window';
export { FirstRefusals } from './lib/rate-limit/first-refusals';
export { canonicalIp } from './lib/ip';
