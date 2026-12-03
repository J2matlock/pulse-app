/**
 * Controls whether user-facing desktop UI copy, release tests, and website copy
 * describe Windows builds as Authenticode-signed or unsigned (SmartScreen warning).
 *
 * Set it to true only for a build made with `npm run package:win -- --sign` (or
 * PULSE_SIGN=1): scripts/build-win.js refuses to build when the two disagree, and
 * tests/release-hygiene.test.ts checks that README, TERMS, SECURITY.md and the
 * in-app text say the same thing.
 */
export const WINDOWS_BUILD_SIGNED = false
