// Entering or leaving the demo starts a new document. Keep its data source
// fixed for the document's lifetime, including history changes.
const path = window.location.pathname
export const demoDocument = path === '/demo' || path.startsWith('/demo/')
