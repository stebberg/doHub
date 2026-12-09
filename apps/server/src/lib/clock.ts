/** Single source of "now" so tests can move time forward. */
let offsetMs = 0;
export const clock = {
  now: () => new Date(Date.now() + offsetMs),
  /** Tests only. */
  advance: (ms: number) => { offsetMs += ms; },
  reset: () => { offsetMs = 0; },
};
