import { ref } from 'vue'

// Shared by the page that starts a scan or cleanup and the sidebar mascot, so
// the little character reacts no matter where it lives on screen.
export const mascotCleaning = ref(false)
