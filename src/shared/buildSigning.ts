/**
 * Controls whether user-facing desktop UI copy, release tests, and website copy
 * describe Windows builds as Authenticode-signed or unsigned (SmartScreen warning).
 *
 * Flip via:
 *   python3 ../pulse-templates/tools/set_windows_signing.py --signed
 */
export const WINDOWS_BUILD_SIGNED = false
