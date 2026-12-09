/* Batch Images — runtime config.
 * beaconEndpoint: anonymous batch counter (batch size, operation, preset,
 * success/failure counts only — never image data or file names).
 * The collection endpoint is https://eccount.pages.dev/count (Cloudflare
 * Pages + Durable Object counter). Leave empty and the beacon stays silent.
 * Nothing in the tool depends on it.
 */
window.BATCH_CONFIG = {
  beaconEndpoint: 'https://eccount.pages.dev/count'
};
