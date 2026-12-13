// Runtime settings. Leave googleMapsKey empty in git: the Pages workflow fills it in from the
// GOOGLE_MAPS_KEY repository secret at deploy time. For local testing, paste a key here but
// don't commit it. The key must be restricted to Places API (New) and your site's referrers.
window.JAPAN27_CONFIG = {
  googleMapsKey: "",
  // Tabs (by URL slug) whose cards get a Google Maps photo per place.
  googlePhotoTabs: ["food-shop"],
};
