/**
 * The public half of the owner's release key pair: it checks that a build (and an update file) is
 * an official PortBee release. Kept apart from the license key pair, so the key that makes license
 * keys (which may one day live on a sales server) can never sign a build.
 *
 * Filled in by:  npm run release -- keys   (the private half stays in ~/portbee-release)
 * While this is empty, builds are checked with the license public key instead, as before.
 */
export const RELEASE_PUBLIC_KEY = `-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEAKhYCweCIf1xO0XHD09CG/yzsFaHWTP+FpPiKw4O5Y1Y=
-----END PUBLIC KEY-----`;
