/* Batch Images — runtime config.
 * beaconEndpoint: anonymous batch counter (batch size, operation, preset,
 * success/failure counts only — never image data or file names).
 * The collection endpoint lives on infrastructure that is currently
 * offline; leave empty and the beacon stays silent until it is wired up.
 * Nothing in the tool depends on it.
 */
window.BATCH_CONFIG = {
  beaconEndpoint: ''
};
